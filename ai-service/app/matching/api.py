from app.shared.api_ids import BusinessId
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
import json
import re
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request as UrlRequest, build_opener

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cv.repository import ParsedCvRevisionRepository
from app.extraction.source_extraction import _NoRedirect
from app.jd.repository import ParsedJdRevisionRepository
from app.matching.algorithm import ALGORITHM_VERSION, MatchResult, compute_match
from app.matching.recommendations import (
    MatchSummaryData,
    RecommendationCandidate,
    ScoredRecommendation,
    build_match_summary,
    extract_cv_quality_flags,
    rank_recommendations,
)
from app.matching.semantic import (
    HYBRID_VERSION,
    apply_hybrid_match,
    compare_hybrid,
    compare_hybrid_batch,
)
from app.matching.shadow import JobMatchingDomain, supported_job
from app.shared.api import ApiContractError
from app.shared.config import Settings, get_settings
from app.shared.database import get_session
from app.shared.privacy import PrivacyTombstone, require_live_cv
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


_SENIORITY_PATTERN = re.compile(r"^[A-Za-z0-9_| -]{1,200}$")
_MAX_MATCHABLE_RESPONSE_BYTES = 262144
_MAX_MATCHABLE_CANDIDATES = 500


class MatchableJobCandidate(BaseModel):
    jobId: BusinessId
    jobVersionId: BusinessId
    companyId: BusinessId


class JobRecommendationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cvVersionId: BusinessId = Field(description="Confirmed CV version ID to generate job recommendations for")
    limit: int = Field(default=20, ge=1, le=50)
    offset: int = Field(default=0, ge=0, le=_MAX_MATCHABLE_CANDIDATES)
    minScore: float = Field(default=0.0, ge=0.0, le=100.0)
    includeDegraded: bool = Field(default=False)
    location: str | None = Field(default=None, max_length=200)
    workMode: Literal["ONSITE", "HYBRID", "REMOTE"] | None = None
    employmentType: Literal["FULL_TIME", "PART_TIME", "CONTRACT", "INTERNSHIP"] | None = None
    seniority: str | None = Field(default=None, max_length=200)
    minSalary: int | None = Field(default=None, ge=0)
    maxSalary: int | None = Field(default=None, ge=0)
    industryId: BusinessId | None = None
    specializationId: BusinessId | None = None

    @field_validator("location", "seniority")
    @classmethod
    def _normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("seniority")
    @classmethod
    def _validate_seniority(cls, value: str | None) -> str | None:
        if value is not None and not _SENIORITY_PATTERN.fullmatch(value):
            raise ValueError("seniority contains unsupported characters")
        return value

    @model_validator(mode="after")
    def _validate_salary_range(self) -> "JobRecommendationRequest":
        if self.minSalary is not None and self.maxSalary is not None and self.minSalary > self.maxSalary:
            raise ValueError("minSalary cannot be greater than maxSalary")
        return self


class JobRecommendationItem(BaseModel):
    rank: int
    jobId: BusinessId
    jobVersionId: BusinessId
    companyId: BusinessId
    status: str
    finalScore: float
    qualityFlags: list[str]
    explanation: dict[str, Any]
    algorithmVersion: str
    taxonomyVersion: str
    summary: MatchPreviewSummary


class JobRecommendationsResponse(BaseModel):
    cvVersionId: BusinessId
    cvRevisionId: BusinessId
    algorithmVersion: str
    taxonomyVersion: str
    asOfMonth: str
    evaluatedJobsCount: int
    totalMatchedCount: int
    degradedCount: int
    cvQualityFlags: list[str]
    items: list[JobRecommendationItem]


def _summary_model(summary: MatchSummaryData) -> MatchPreviewSummary:
    return MatchPreviewSummary(
        matchLevel=summary.match_level,
        headline=summary.headline,
        advice=summary.advice,
        supportedSkills=summary.supported_skills,
        missingSkills=summary.missing_skills,
        uncertainSkills=summary.uncertain_skills,
        totalRequiredSkills=summary.total_required_skills,
        matchedRequiredSkills=summary.matched_required_skills,
    )


def _explanation_payload(
    computed: MatchResult,
    *,
    cv_revision_id: int,
    jd_revision_id: int,
    as_of_month: str,
) -> dict[str, Any]:
    return {
        "components": computed.components,
        "claims": computed.claims,
        "penalty": computed.penalty,
        "penaltyVersion": computed.penalty_version,
        "confidence": computed.confidence,
        "inputRevisions": {
            "cv": str(cv_revision_id),
            "jd": str(jd_revision_id),
            "asOfMonth": as_of_month,
        },
    }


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


def fetch_matchable_jobs(
    request: JobRecommendationRequest,
    http_request: Request,
    settings: Settings | None = None,
) -> list[RecommendationCandidate]:
    resolved_settings = settings or get_settings()
    base = resolved_settings.matching_core_jobs_url.rstrip("/")
    parsed = urlsplit(base)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path != "/api/v2/public/jobs/matchable"
    ):
        raise ApiContractError(503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation")

    params: dict[str, str] = {"limit": str(_MAX_MATCHABLE_CANDIDATES)}
    if request.location:
        params["location"] = request.location
    if request.workMode:
        params["workMode"] = request.workMode
    if request.employmentType:
        params["employmentType"] = request.employmentType
    if request.seniority:
        params["seniority"] = request.seniority
    if request.minSalary is not None:
        params["minSalary"] = str(request.minSalary)
    if request.maxSalary is not None:
        params["maxSalary"] = str(request.maxSalary)
    if request.industryId is not None:
        params["industryId"] = str(request.industryId)
    if request.specializationId is not None:
        params["specializationId"] = str(request.specializationId)

    url = f"{base}?{urlencode(params)}"
    headers = {"Accept": "application/json"}
    correlation_id = getattr(http_request.state, "correlation_id", None)
    if correlation_id:
        headers["X-Correlation-Id"] = str(correlation_id)

    req = UrlRequest(url, headers=headers, method="GET")
    try:
        with build_opener(_NoRedirect()).open(
            req, timeout=resolved_settings.matching_core_jobs_timeout_seconds
        ) as response:
            if response.status != 200:
                raise ApiContractError(
                    503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation"
                )
            raw = response.read(_MAX_MATCHABLE_RESPONSE_BYTES + 1)
    except HTTPError as error:
        error.close()
        raise ApiContractError(
            503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation"
        ) from None
    except (URLError, OSError):
        raise ApiContractError(
            503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation"
        ) from None

    if len(raw) > _MAX_MATCHABLE_RESPONSE_BYTES:
        raise ApiContractError(503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation")

    try:
        parsed_candidates = TypeAdapter(list[MatchableJobCandidate]).validate_python(json.loads(raw))
    except (UnicodeDecodeError, json.JSONDecodeError, ValidationError):
        raise ApiContractError(
            503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation"
        ) from None

    if len(parsed_candidates) > _MAX_MATCHABLE_CANDIDATES:
        raise ApiContractError(503, "CORE_JOB_POOL_UNAVAILABLE", "Could not load open IT jobs for recommendation")

    seen_versions: set[int] = set()
    candidates: list[RecommendationCandidate] = []
    for candidate in parsed_candidates:
        if candidate.jobVersionId in seen_versions:
            continue
        seen_versions.add(candidate.jobVersionId)
        candidates.append(
            RecommendationCandidate(
                job_id=candidate.jobId,
                job_version_id=candidate.jobVersionId,
                company_id=candidate.companyId,
            )
        )
    return candidates


@dataclass(frozen=True, slots=True)
class MatchingRuntimeConfig:
    matching_mode: str = "baseline"
    semantic_cache_directory: str | None = None
    semantic_max_input_chars: int = 20000


def get_matching_runtime_config() -> MatchingRuntimeConfig:
    try:
        settings = get_settings()
    except ValidationError:
        return MatchingRuntimeConfig()
    return MatchingRuntimeConfig(
        matching_mode=settings.matching_mode,
        semantic_cache_directory=settings.semantic_cache_directory,
        semantic_max_input_chars=settings.semantic_max_input_chars,
    )


def get_matchable_jobs_reader() -> Callable[[JobRecommendationRequest, Request], list[RecommendationCandidate]]:
    return fetch_matchable_jobs


@router.post("/preview", response_model=MatchPreviewResponse)
def preview_match(
    request: MatchPreviewRequest,
    http_request: Request,
    principal: AuthenticatedPrincipal = Depends(require_access_token),
    session: Session = Depends(get_session),
    preview_verifier: Callable[[BusinessId, Request], None] = Depends(get_jd_preview_verifier),
    runtime_config: MatchingRuntimeConfig = Depends(get_matching_runtime_config),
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

    resolved_algorithm = ALGORITHM_VERSION
    if runtime_config.matching_mode == "hybrid" and computed.status == "COMPLETED":
        comparison = compare_hybrid(
            cv_revision.payload,
            jd_revision.payload,
            computed.final_score,
            cache_directory=runtime_config.semantic_cache_directory,
            max_chars=runtime_config.semantic_max_input_chars,
            active_status="HYBRID",
        )
        computed, resolved_algorithm = apply_hybrid_match(computed, comparison)

    summary = _summary_model(build_match_summary(computed))

    return MatchPreviewResponse(
        status=computed.status,
        finalScore=computed.final_score,
        qualityFlags=computed.quality_flags,
        explanation=_explanation_payload(
            computed,
            cv_revision_id=cv_revision.id,
            jd_revision_id=jd_revision.id,
            as_of_month=as_of_month,
        ),
        algorithmVersion=resolved_algorithm,
        taxonomyVersion=resolved_taxonomy_version,
        cvVersionId=request.cvVersionId,
        jobVersionId=request.jobVersionId,
        summary=summary,
    )


@router.post("/recommendations", response_model=JobRecommendationsResponse)
def recommend_jobs(
    request: JobRecommendationRequest,
    http_request: Request,
    principal: AuthenticatedPrincipal = Depends(require_access_token),
    session: Session = Depends(get_session),
    matchable_jobs_reader: Callable[
        [JobRecommendationRequest, Request], list[RecommendationCandidate]
    ] = Depends(get_matchable_jobs_reader),
    runtime_config: MatchingRuntimeConfig = Depends(get_matching_runtime_config),
) -> JobRecommendationsResponse:
    if "CANDIDATE" not in principal.roles:
        raise ApiContractError(403, "FORBIDDEN", "Candidate role is required")
    require_live_cv(session, request.cvVersionId)
    cv_repo = ParsedCvRevisionRepository(session)
    if cv_repo.find_owned(request.cvVersionId, principal.subject) is None:
        raise ApiContractError(404, "CV_NOT_FOUND", "Parsed CV was not found for this user")
    cv_revision = cv_repo.find_confirmed(request.cvVersionId)
    if cv_revision is None or cv_revision.owner_user_id != principal.subject:
        raise ApiContractError(409, "CV_NOT_CONFIRMED", "Parsed CV must be confirmed before matching")

    candidates = matchable_jobs_reader(request, http_request)
    as_of_month = datetime.now(UTC).strftime("%Y-%m")
    cv_quality_flags = extract_cv_quality_flags(cv_revision.payload)
    has_catalog = session.get(SkillCatalogRecord, 1) is not None

    scored: list[ScoredRecommendation] = []
    if has_catalog:
        with use_taxonomy(snapshot(session)):
            resolved_taxonomy_version = taxonomy_version()
            scored = _score_candidates(
                session,
                cv_revision.payload,
                candidates,
                as_of_month=as_of_month,
                runtime_config=runtime_config,
            )
    else:
        resolved_taxonomy_version = str(
            cv_revision.payload.get("document", {}).get("taxonomyVersion") or taxonomy_version()
        )
        scored = _score_candidates(
            session,
            cv_revision.payload,
            candidates,
            as_of_month=as_of_month,
            runtime_config=runtime_config,
        )

    ranked, total_matched_count, degraded_count = rank_recommendations(
        scored,
        min_score=request.minScore,
        include_degraded=request.includeDegraded,
        limit=request.limit,
        offset=request.offset,
    )

    items = [
        JobRecommendationItem(
            rank=index,
            jobId=item.job_id,
            jobVersionId=item.job_version_id,
            companyId=item.company_id,
            status=item.computed.status,
            finalScore=item.computed.final_score,
            qualityFlags=item.computed.quality_flags,
            explanation=_explanation_payload(
                item.computed,
                cv_revision_id=cv_revision.id,
                jd_revision_id=item.jd_revision_id,
                as_of_month=as_of_month,
            ),
            algorithmVersion=item.algorithm_version,
            taxonomyVersion=resolved_taxonomy_version,
            summary=_summary_model(item.summary),
        )
        for index, item in enumerate(ranked, start=request.offset + 1)
    ]

    response_algorithm = (
        HYBRID_VERSION
        if any(item.algorithm_version == HYBRID_VERSION for item in (ranked or scored))
        else ALGORITHM_VERSION
    )

    return JobRecommendationsResponse(
        cvVersionId=request.cvVersionId,
        cvRevisionId=cv_revision.id,
        algorithmVersion=response_algorithm,
        taxonomyVersion=resolved_taxonomy_version,
        asOfMonth=as_of_month,
        evaluatedJobsCount=len(scored),
        totalMatchedCount=total_matched_count,
        degradedCount=degraded_count,
        cvQualityFlags=cv_quality_flags,
        items=items,
    )


def _score_candidates(
    session: Session,
    cv_payload: dict[str, Any],
    candidates: list[RecommendationCandidate],
    *,
    as_of_month: str,
    runtime_config: MatchingRuntimeConfig | None = None,
) -> list[ScoredRecommendation]:
    if not candidates:
        return []
    version_ids = [candidate.job_version_id for candidate in candidates]
    tombstoned = set(
        session.scalars(
            select(PrivacyTombstone.resource_id).where(
                PrivacyTombstone.kind == "JD",
                PrivacyTombstone.resource_id.in_(version_ids),
            )
        ).all()
    )
    outside_it = set(
        session.scalars(
            select(JobMatchingDomain.job_version_id).where(
                JobMatchingDomain.job_version_id.in_(version_ids),
                JobMatchingDomain.domain != "IT",
            )
        ).all()
    )
    eligible_ids = [
        version_id
        for version_id in version_ids
        if version_id not in tombstoned and version_id not in outside_it
    ]
    confirmed_jds = ParsedJdRevisionRepository(session).find_confirmed_batch(eligible_ids)

    baseline_entries: list[tuple[RecommendationCandidate, Any, MatchResult]] = []
    for candidate in candidates:
        if candidate.job_version_id in tombstoned or candidate.job_version_id in outside_it:
            continue
        jd_revision = confirmed_jds.get(candidate.job_version_id)
        if jd_revision is None:
            continue
        computed = compute_match(cv_payload, jd_revision.payload, as_of_month=as_of_month)
        baseline_entries.append((candidate, jd_revision, computed))

    comparisons: dict[int, Any] = {}
    if runtime_config is not None and runtime_config.matching_mode == "hybrid":
        completed_jds = {
            candidate.job_version_id: jd_revision.payload
            for candidate, jd_revision, computed in baseline_entries
            if computed.status == "COMPLETED"
        }
        completed_baselines = {
            candidate.job_version_id: computed.final_score
            for candidate, _jd_revision, computed in baseline_entries
            if computed.status == "COMPLETED"
        }
        if completed_jds:
            comparisons = compare_hybrid_batch(
                cv_payload,
                completed_jds,
                completed_baselines,
                cache_directory=runtime_config.semantic_cache_directory,
                max_chars=runtime_config.semantic_max_input_chars,
                active_status="HYBRID",
            )

    scored: list[ScoredRecommendation] = []
    for candidate, jd_revision, computed in baseline_entries:
        resolved_algorithm = ALGORITHM_VERSION
        comparison = comparisons.get(candidate.job_version_id)
        if comparison is not None:
            computed, resolved_algorithm = apply_hybrid_match(computed, comparison)
        summary = build_match_summary(computed)
        scored.append(
            ScoredRecommendation(
                job_id=candidate.job_id,
                job_version_id=candidate.job_version_id,
                company_id=candidate.company_id,
                jd_revision_id=jd_revision.id,
                computed=computed,
                summary=summary,
                algorithm_version=resolved_algorithm,
            )
        )
    return scored
