from app.shared.api_ids import BusinessId
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request as UrlRequest, build_opener

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.cv.repository import ParsedCvRevisionRepository
from app.extraction.source_extraction import _NoRedirect
from app.jd.repository import ParsedJdRevisionRepository
from app.matching.algorithm import ALGORITHM_VERSION, compute_match
from app.matching.shadow import supported_job
from app.shared.api import ApiContractError
from app.shared.config import Settings, get_settings
from app.shared.database import get_session
from app.shared.privacy import require_live_cv
from app.shared.security import AuthenticatedPrincipal, require_access_token
from app.taxonomy.catalog import SkillCatalogRecord, snapshot
from app.taxonomy.normalizer import taxonomy_version, use_taxonomy
from app.taxonomy.occurrences import require_live_jd

router = APIRouter(
    prefix="/api/v2/matching-requests",
    tags=["matching"],
    dependencies=[Depends(require_access_token)],
)


class MatchPreviewRequest(BaseModel):
    cvVersionId: BusinessId = Field(description="The CV version ID to test match against the Job")
    jobVersionId: BusinessId = Field(description="The target Job version ID")


class MatchPreviewSummary(BaseModel):
    matchLevel: str = Field(description="EXCELLENT | GOOD | POTENTIAL | NEEDS_DEVELOPMENT")
    headline: str
    advice: str
    supportedSkills: list[str]
    missingSkills: list[str]
    uncertainSkills: list[str] = Field(
        default_factory=list,
        description="Required skills stated in the CV without source evidence; not counted as matched",
    )
    totalRequiredSkills: int
    matchedRequiredSkills: int


class MatchPreviewResponse(BaseModel):
    status: str
    finalScore: float
    qualityFlags: list[str]
    explanation: dict[str, Any]
    algorithmVersion: str
    taxonomyVersion: str
    cvVersionId: BusinessId
    jobVersionId: BusinessId
    summary: MatchPreviewSummary


def verify_jd_preview_access(
    job_version_id: BusinessId,
    http_request: Request,
    settings: Settings | None = None,
) -> None:
    resolved_settings = settings or get_settings()
    base = resolved_settings.jd_core_access_base_url.rstrip("/")
    parsed = urlsplit(base)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ApiContractError(503, "CORE_ACCESS_CHECK_UNAVAILABLE", "Core access endpoint is invalid")
    url = f"{base}/{job_version_id}/preview-access"
    headers = {
        "Authorization": http_request.headers.get("Authorization", ""),
        "Accept": "application/json",
    }
    correlation_id = getattr(http_request.state, "correlation_id", None)
    if correlation_id:
        headers["X-Correlation-Id"] = str(correlation_id)
    req = UrlRequest(url, headers=headers, method="GET")
    try:
        with build_opener(_NoRedirect()).open(req, timeout=resolved_settings.jd_core_access_timeout_seconds) as response:
            if response.status != 200:
                raise ApiContractError(404, "JD_NOT_FOUND", "Confirmed JD was not found for this position")
    except HTTPError as error:
        error.close()
        if error.code in (401, 403, 404):
            raise ApiContractError(404, "JD_NOT_FOUND", "Confirmed JD was not found for this position") from None
        raise ApiContractError(503, "CORE_ACCESS_CHECK_UNAVAILABLE", "Could not verify job visibility") from None
    except (URLError, OSError):
        raise ApiContractError(503, "CORE_ACCESS_CHECK_UNAVAILABLE", "Could not verify job visibility") from None


def get_jd_preview_verifier() -> Callable[[BusinessId, Request], None]:
    return verify_jd_preview_access


@router.post("/preview", response_model=MatchPreviewResponse)
def preview_match(
    request: MatchPreviewRequest,
    http_request: Request,
    principal: AuthenticatedPrincipal = Depends(require_access_token),
    session: Session = Depends(get_session),
    preview_verifier: Callable[[BusinessId, Request], None] = Depends(get_jd_preview_verifier),
) -> MatchPreviewResponse:
    if "CANDIDATE" not in principal.roles:
        raise ApiContractError(403, "FORBIDDEN", "Candidate role is required")
    require_live_cv(session, request.cvVersionId)
    cv_repo = ParsedCvRevisionRepository(session)
    if cv_repo.find_owned(request.cvVersionId, principal.subject) is None:
        raise ApiContractError(404, "CV_NOT_FOUND", "Parsed CV was not found for this user")
    # Score the same confirmed revision the application worker will use, not an unconfirmed draft.
    cv_revision = cv_repo.find_confirmed(request.cvVersionId)
    if cv_revision is None or cv_revision.owner_user_id != principal.subject:
        raise ApiContractError(409, "CV_NOT_CONFIRMED", "Parsed CV must be confirmed before matching")

    preview_verifier(request.jobVersionId, http_request)
    require_live_jd(session, request.jobVersionId)
    jd_repo = ParsedJdRevisionRepository(session)
    jd_revision = jd_repo.find_confirmed(request.jobVersionId)
    if jd_revision is None:
        raise ApiContractError(404, "JD_NOT_FOUND", "Confirmed JD was not found for this position")
    if not supported_job(session, request.jobVersionId):
        raise ApiContractError(409, "JOB_MATCHING_UNSUPPORTED", "AI matching is only supported for IT jobs")

    as_of_month = datetime.now(UTC).strftime("%Y-%m")
    if session.get(SkillCatalogRecord, 1) is not None:
        with use_taxonomy(snapshot(session)):
            computed = compute_match(cv_revision.payload, jd_revision.payload, as_of_month=as_of_month)
            resolved_taxonomy_version = taxonomy_version()
    else:
        computed = compute_match(cv_revision.payload, jd_revision.payload, as_of_month=as_of_month)
        resolved_taxonomy_version = str(
            jd_revision.payload.get("document", {}).get("taxonomyVersion") or taxonomy_version()
        )

    skills_by_type: dict[str, list[str]] = {"SUPPORTED": [], "MISSING": [], "UNCERTAIN": []}
    total_required = 0
    for claim in computed.claims:
        if claim.get("component", "REQUIRED_SKILLS") != "REQUIRED_SKILLS":
            continue
        claim_type = claim.get("type")
        if claim_type not in skills_by_type:
            continue
        total_required += 1
        label = claim.get("label") or claim.get("skillId") or claim.get("subject") or ""
        if label and label not in skills_by_type[claim_type]:
            skills_by_type[claim_type].append(label)
    supported_skills = skills_by_type["SUPPORTED"]
    missing_skills = skills_by_type["MISSING"]
    matched_required = sum(
        claim.get("component", "REQUIRED_SKILLS") == "REQUIRED_SKILLS" and claim.get("type") == "SUPPORTED"
        for claim in computed.claims
    )

    score = computed.final_score
    if score >= 80.0:
        match_level = "EXCELLENT"
        headline = "Hồ sơ của bạn rất phù hợp với vị trí này!"
        advice = "Bạn đáp ứng hầu hết kỹ năng trọng yếu. Hãy tự tin ứng tuyển ngay!"
    elif score >= 60.0:
        match_level = "GOOD"
        headline = "Hồ sơ của bạn phù hợp tốt với vị trí này."
        advice = "Bạn đáp ứng phần lớn yêu cầu. Trong thư ứng tuyển, hãy làm nổi bật thêm kinh nghiệm liên quan đến các kỹ năng còn thiếu để tăng điểm cộng."
    elif score >= 40.0:
        match_level = "POTENTIAL"
        headline = "Hồ sơ tiềm năng, có một số kỹ năng phù hợp."
        advice = "Bạn có nền tảng tốt nhưng còn thiếu một số kỹ năng cốt lõi. Hãy làm rõ các dự án thực tế hoặc khả năng học hỏi nhanh trong đơn ứng tuyển."
    else:
        match_level = "NEEDS_DEVELOPMENT"
        headline = "Chưa đáp ứng nhiều yêu cầu cốt lõi của vị trí."
        advice = "Vị trí này đòi hỏi một số công nghệ hoặc số năm kinh nghiệm mà hồ sơ của bạn chưa thể hiện rõ. Bạn có thể cập nhật thêm kinh nghiệm hoặc tìm vị trí phù hợp hơn."

    # A high score from weak signals must not read as a confident recommendation.
    if "NO_REQUIRED_SKILLS" in computed.quality_flags:
        headline = "Tin tuyển dụng chưa nêu kỹ năng bắt buộc, kết quả chỉ mang tính tham khảo."
        advice = "Tin tuyển dụng chưa xác định rõ kỹ năng bắt buộc. Hãy đọc kỹ mô tả công việc trước khi quyết định ứng tuyển."
    elif "CV_SKILLS_UNAVAILABLE" in computed.quality_flags:
        headline = "CV chưa có kỹ năng được xác minh, kết quả chỉ mang tính tham khảo."
        advice = "CV chưa có kỹ năng được xác minh. Hãy kiểm tra và bổ sung bằng chứng kỹ năng trong CV để đánh giá chính xác hơn."
    if skills_by_type["UNCERTAIN"]:
        uncertain_claims = [
            claim for claim in computed.claims
            if claim.get("component", "REQUIRED_SKILLS") == "REQUIRED_SKILLS" and claim.get("type") == "UNCERTAIN"
        ]
        has_user_asserted = any(claim.get("limitationCode") == "USER_ASSERTED_NO_EVIDENCE" for claim in uncertain_claims)
        has_related = any(claim.get("limitationCode") == "RELATED_SKILL_MATCH" for claim in uncertain_claims)
        if has_user_asserted or not has_related:
            advice += " Một số kỹ năng bạn tự khai chưa có minh chứng trong CV; hãy bổ sung dự án hoặc kinh nghiệm cụ thể để được tính điểm."
        if has_related:
            advice += " Một số kỹ năng được ghi nhận bán phần từ công nghệ liên quan trong CV; hãy nêu rõ kỹ năng yêu cầu nếu bạn đã có kinh nghiệm trực tiếp."

    summary = MatchPreviewSummary(
        matchLevel=match_level,
        headline=headline,
        advice=advice,
        supportedSkills=supported_skills,
        missingSkills=missing_skills,
        uncertainSkills=skills_by_type["UNCERTAIN"],
        totalRequiredSkills=total_required,
        matchedRequiredSkills=matched_required,
    )

    return MatchPreviewResponse(
        status=computed.status,
        finalScore=computed.final_score,
        qualityFlags=computed.quality_flags,
        explanation={
            "components": computed.components,
            "claims": computed.claims,
            "penalty": computed.penalty,
            "penaltyVersion": computed.penalty_version,
            "confidence": computed.confidence,
            "inputRevisions": {
                "cv": str(cv_revision.id),
                "jd": str(jd_revision.id),
                "asOfMonth": as_of_month,
            },
        },
        algorithmVersion=ALGORITHM_VERSION,
        taxonomyVersion=resolved_taxonomy_version,
        cvVersionId=request.cvVersionId,
        jobVersionId=request.jobVersionId,
        summary=summary,
    )
