"""Pure ranking and summary helpers for CV-based job recommendations."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.matching.algorithm import ALGORITHM_VERSION, MatchResult


@dataclass(frozen=True, slots=True)
class MatchSummaryData:
    match_level: str
    headline: str
    advice: str
    supported_skills: list[str]
    missing_skills: list[str]
    uncertain_skills: list[str]
    total_required_skills: int
    matched_required_skills: int


@dataclass(frozen=True, slots=True)
class RecommendationCandidate:
    job_id: int
    job_version_id: int
    company_id: int


@dataclass(frozen=True, slots=True)
class ScoredRecommendation:
    job_id: int
    job_version_id: int
    company_id: int
    jd_revision_id: int
    computed: MatchResult
    summary: MatchSummaryData
    algorithm_version: str = ALGORITHM_VERSION


def build_match_summary(computed: MatchResult) -> MatchSummaryData:
    """Build candidate-facing summary and cautious advice from deterministic match output."""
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
        advice = (
            "Bạn đáp ứng phần lớn yêu cầu. Trong thư ứng tuyển, hãy làm nổi bật thêm kinh nghiệm "
            "liên quan đến các kỹ năng còn thiếu để tăng điểm cộng."
        )
    elif score >= 40.0:
        match_level = "POTENTIAL"
        headline = "Hồ sơ tiềm năng, có một số kỹ năng phù hợp."
        advice = (
            "Bạn có nền tảng tốt nhưng còn thiếu một số kỹ năng cốt lõi. Hãy làm rõ các dự án "
            "thực tế hoặc khả năng học hỏi nhanh trong đơn ứng tuyển."
        )
    else:
        match_level = "NEEDS_DEVELOPMENT"
        headline = "Chưa đáp ứng nhiều yêu cầu cốt lõi của vị trí."
        advice = (
            "Vị trí này đòi hỏi một số công nghệ hoặc số năm kinh nghiệm mà hồ sơ của bạn chưa "
            "thể hiện rõ. Bạn có thể cập nhật thêm kinh nghiệm hoặc tìm vị trí phù hợp hơn."
        )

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

    return MatchSummaryData(
        match_level=match_level,
        headline=headline,
        advice=advice,
        supported_skills=supported_skills,
        missing_skills=missing_skills,
        uncertain_skills=skills_by_type["UNCERTAIN"],
        total_required_skills=total_required,
        matched_required_skills=matched_required,
    )


def extract_cv_quality_flags(cv_payload: dict[str, Any]) -> list[str]:
    """Identify CV-level skill availability warnings before scoring against JDs."""
    evidence_ids = {
        str(loc.get("id"))
        for loc in (cv_payload.get("evidence") or [])
        if isinstance(loc, dict) and loc.get("id")
    }
    has_verified_skill = False
    for skill in cv_payload.get("skills") or []:
        if not isinstance(skill, dict):
            continue
        is_known = skill.get("normalizationStatus") == "KNOWN" and bool(skill.get("canonicalSkillId"))
        provenance = skill.get("provenance")
        ids = skill.get("evidenceIds") or []
        if is_known and not (provenance == "USER_ASSERTED" and not ids):
            has_verified_skill = True
            break
        if (
            not skill.get("canonicalSkillId")
            and provenance in {"EXTRACTED", "USER_CONFIRMED"}
            and ids
            and any(eid in evidence_ids for eid in ids)
        ):
            has_verified_skill = True
            break
    return [] if has_verified_skill else ["CV_SKILLS_UNAVAILABLE"]


def rank_recommendations(
    scored: list[ScoredRecommendation],
    *,
    min_score: float = 0.0,
    include_degraded: bool = False,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[ScoredRecommendation], int, int]:
    """Filter and deterministically rank scored IT jobs for a candidate CV."""
    degraded_count = sum(1 for item in scored if item.computed.status == "DEGRADED")
    eligible: list[ScoredRecommendation] = []
    for item in scored:
        if item.computed.status == "COMPLETED":
            if item.computed.final_score >= min_score:
                eligible.append(item)
        elif item.computed.status == "DEGRADED":
            # Weak-signal DEGRADED jobs must not pass a star/score threshold filter.
            if include_degraded and min_score == 0.0:
                eligible.append(item)

    eligible.sort(
        key=lambda item: (
            0 if item.computed.status == "COMPLETED" else 1,
            -item.computed.final_score,
            -(
                item.summary.matched_required_skills / item.summary.total_required_skills
                if item.summary.total_required_skills
                else 0.0
            ),
            -item.summary.matched_required_skills,
            -item.computed.confidence,
            item.job_version_id,
        )
    )
    return eligible[offset:offset + limit], len(eligible), degraded_count
