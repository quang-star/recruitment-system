from __future__ import annotations

import html
from app.shared.identities import parse_id
import re
from typing import Any
import unicodedata
from uuid import UUID, uuid5

from app.taxonomy.normalizer import extract_known_skills, taxonomy_version
from app.taxonomy.roles import role_family, role_level
from app.extraction.evidence import attach_source_evidence, skill_locations


PARSER_VERSION = "rules-v0.4.2"
_EVIDENCE_NAMESPACE = UUID("6d3d1b4f-1d29-4eaa-8a8f-bcc2a66f7ce4")
_PREFERRED_MARKERS = ("nice to have", "preferred", "ưu tiên", "lợi thế", "điểm cộng")
_REQUIRED_MARKERS = (
    "required",
    "requirements",
    "must have",
    "bắt buộc",
    "yêu cầu chính",
    "yêu cầu công việc",
    "yêu cầu ứng viên",
    "qualifications",
)
_YEARS_RE = re.compile(r"(\d+)\s*(?:\+\s*)?(?:năm|years?)\b", re.I)
_COMPANY_HISTORY_RE = re.compile(
    r"\b(?:founded|established|in business|history|thành lập|phát triển|hình thành)\b",
    re.I,
)
_EXP_CONTEXT_RE = re.compile(r"\b(?:experience|kinh nghiệm|exp)\b", re.I)
_HTML_TAG_RE = re.compile(r"</?(?:p|div|br|ul|ol|li|h[1-6]|strong|b|em|i|span|a)\b[^>]*>", re.I)
_BLOCK_BREAK_RE = re.compile(r"</?(?:p|div|ul|ol|li|h[1-6]|br\s*/?)[^>]*>", re.I)


def _normalize_jd_text(raw: str) -> str:
    """Convert rich-text JD HTML to line-separated plain text while preserving list boundaries."""
    if not raw:
        return raw
    raw = unicodedata.normalize("NFC", raw)
    if not _HTML_TAG_RE.search(raw):
        return raw
    with_breaks = _BLOCK_BREAK_RE.sub("\n", raw)
    stripped = re.sub(r"<[^>]+>", "", with_breaks)
    unescaped = html.unescape(stripped)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in unescaped.splitlines()]
    return "\n".join(line for line in lines if line)


def parse_jd(job_version_id: str, source_hash: str, title: str,
             description: str, requirements_text: str, *, enricher=None) -> dict[str, object]:
    """Create a conservative, contract-compatible ParsedJD baseline.

    The parser only emits a canonical skill when an exact taxonomy alias is found.
    Unknown terms are intentionally left out instead of inventing taxonomy IDs.
    """
    parse_id(job_version_id)
    description = _normalize_jd_text(description)
    requirements_text = _normalize_jd_text(requirements_text)
    combined = f"{title}\n{description}\n{requirements_text}"
    lowered = combined.casefold()
    language = "vi" if any(character in lowered for character in "ăâđêôơư") else "en"
    family = _family(title)
    level = _level(title)
    title_evidence = str(uuid5(_EVIDENCE_NAMESPACE, f"{job_version_id}:title"))
    required_skills, preferred_skills = _skills(job_version_id, title, description, requirements_text)
    education = _education_requirements(job_version_id, combined)
    languages = _language_requirements(job_version_id, combined)
    responsibilities: list[dict[str, Any]] = []
    for index, sentence in enumerate(_sentences(description), start=1):
        responsibilities.append({
            "raw": sentence[:1000],
            "normalizedValue": None,
            "required": True,
            "evidenceIds": [str(uuid5(_EVIDENCE_NAMESPACE, f"{job_version_id}:responsibility:{index}"))],
            "confidence": 0.72,
            "confirmedByRecruiter": False,
        })
    quality_flags: list[str] = []
    if len(combined.strip()) < 120:
        quality_flags.append("LOW_TEXT_SIGNAL")
    if not required_skills and not preferred_skills:
        quality_flags.append("NO_CANONICAL_SKILLS")
    if not responsibilities:
        quality_flags.append("NO_RESPONSIBILITIES")
    payload: dict[str, Any] = {
        "$schema": "https://smart-recruitment.local/contracts/schemas/parsed-jd-v2.schema.json",
        "schemaVersion": "parsed-jd/2.0",
        "document": {
            "jobVersionId": job_version_id,
            "language": language,
            "sourceHash": source_hash,
            "taxonomyVersion": taxonomy_version(),
            "parserVersion": f"{PARSER_VERSION}+taxonomy-{taxonomy_version()}",
        },
        "title": {
            "raw": title.strip(),
            "canonicalFamily": family,
            "level": level,
            "confidence": 0.85 if family or level else 0.55,
            "evidenceIds": [title_evidence],
        },
        "requirements": {
            "requiredSkills": required_skills,
            "preferredSkills": preferred_skills,
            "minimumRelevantExperienceMonths": _minimum_experience_months(requirements_text, description),
            "education": education,
            "languages": languages,
        },
        "responsibilities": responsibilities,
        "evidence": skill_locations(combined, required_skills + preferred_skills),
        "overallConfidence": 0.78 if (required_skills or preferred_skills) and responsibilities else 0.45,
        "qualityFlags": quality_flags,
    }
    attach_source_evidence(payload["title"], combined, title.strip(), payload["evidence"], within=title)
    for item in responsibilities:
        attach_source_evidence(item, combined, item["raw"], payload["evidence"], within=description)
    for requirement in education + languages:
        attach_source_evidence(requirement, combined, str(requirement["raw"]), payload["evidence"])
    return enricher("jd", combined, payload) if enricher is not None else payload


_PREFERRED_MARKER_RE = re.compile(
    "|".join(re.escape(marker) for marker in _PREFERRED_MARKERS),
    re.I,
)


def _split_inline_preferred(line: str) -> list[tuple[str, bool | None]]:
    """Classify a JD line into (segment, override_preferred_mode) slices.

    Headings (or lines starting with a section marker) return ``None`` as override
    when they only declare a section mode, or flip the section mode via
    ``_line_mode_change``. Inline mentions such as ``Java, ưu tiên biết Spring Boot``
    or single-line ``Required: Java. Preferred: Docker.`` split the trailing
    preferred clause without mutating subsequent bullets.
    """
    stripped = line.strip()
    lowered = stripped.casefold()
    # Check whether the line starts with or acts as a section header.
    leading = re.sub(r"^[-•*\d.)\s]+", "", lowered)
    starts_with_preferred = any(leading.startswith(marker) for marker in _PREFERRED_MARKERS)
    starts_with_required = any(leading.startswith(marker) for marker in _REQUIRED_MARKERS)
    is_short_heading = len(stripped.split()) <= 6 or stripped.endswith(":")
    has_preferred = any(marker in lowered for marker in _PREFERRED_MARKERS)
    has_required = any(marker in lowered for marker in _REQUIRED_MARKERS)

    if starts_with_preferred or (has_preferred and is_short_heading and not has_required):
        return [(line, True)]
    if has_preferred and not starts_with_preferred and not stripped.endswith(":"):
        match = _PREFERRED_MARKER_RE.search(line)
        if match is not None and match.start() > 0:
            before = line[:match.start()]
            after = line[match.start():]
            before_mode = False if (starts_with_required or has_required) else None
            return [(before, before_mode), (after, True)]
    if starts_with_required or (has_required and is_short_heading):
        return [(line, False)]

    if has_preferred and not has_required:
        return [(line, True)]

    if has_required:
        return [(line, False)]
    return [(line, None)]


def _skills(job_version_id: str, title: str, description: str,
            requirements_text: str) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    required: list[dict[str, object]] = []
    preferred: list[dict[str, object]] = []
    seen: set[str] = set()
    sections = (
        [title, *description.splitlines()],
        requirements_text.splitlines(),
    )
    line_number = 0
    for section_lines in sections:
        preferred_mode = False
        for line in section_lines:
            line_number += 1
            lowered = line.casefold().strip()
            if not lowered:
                continue
            slices = _split_inline_preferred(line)
            if len(slices) == 1 and slices[0][1] is not None:
                # Only update persistent mode when the line acts as a heading/prefix
                # or has no inline split (e.g. a full preferred/required header line).
                leading = re.sub(r"^[-•*\d.)\s]+", "", lowered)
                is_heading_or_prefix = (
                    len(line.strip().split()) <= 6
                    or line.strip().endswith(":")
                    or any(leading.startswith(m) for m in _PREFERRED_MARKERS + _REQUIRED_MARKERS)
                )
                if is_heading_or_prefix or slices[0][1] is False:
                    preferred_mode = slices[0][1]
            for segment, override_pref in slices:
                is_preferred = preferred_mode if override_pref is None else override_pref
                for skill in extract_known_skills(segment):
                    if skill.stable_id in seen:
                        continue
                    seen.add(skill.stable_id)
                    item: dict[str, object] = {
                        "raw": skill.raw,
                        "canonicalSkillId": skill.stable_id,
                        "normalizationStatus": "KNOWN",
                        "criticality": "NORMAL" if is_preferred else "CRITICAL",
                        "minimumMonths": _minimum_months(requirements_text, skill.raw),
                        "evidenceIds": [str(uuid5(
                            _EVIDENCE_NAMESPACE,
                            f"{job_version_id}:skill:{skill.stable_id}:line:{line_number}",
                        ))],
                        "confidence": 0.94,
                        "confirmedByRecruiter": False,
                    }
                    (preferred if is_preferred else required).append(item)
    return required, preferred


def _sentences(value: str) -> list[str]:
    return [part.strip(" -•\t") for part in re.split(r"[\n!?;]+|(?<!\d)\.|\.(?!\d)", value) if part.strip(" -•\t")]


def _minimum_experience_months(requirements_text: str, description: str) -> int | None:
    req_lines = [line.strip() for line in requirements_text.splitlines() if line.strip()]
    for line in req_lines:
        if _COMPANY_HISTORY_RE.search(line) and not _EXP_CONTEXT_RE.search(line):
            continue
        if _EXP_CONTEXT_RE.search(line):
            match = _YEARS_RE.search(line)
            if match:
                return int(match.group(1)) * 12
    for line in req_lines:
        if _COMPANY_HISTORY_RE.search(line):
            continue
        match = _YEARS_RE.search(line)
        if match:
            return int(match.group(1)) * 12
    for line in description.splitlines():
        cleaned = line.strip()
        if not cleaned or _COMPANY_HISTORY_RE.search(cleaned) or not _EXP_CONTEXT_RE.search(cleaned):
            continue
        match = _YEARS_RE.search(cleaned)
        if match:
            return int(match.group(1)) * 12
    return None


def _minimum_months(value: str, alias: str) -> int | None:
    lowered_value = value.casefold()
    if alias:
        escaped_alias = re.escape(alias.casefold())
        match = re.search(rf"(\d+)\s*(?:\+\s*)?(?:năm|years?)\b[^\n,;.]{{0,80}}{escaped_alias}", lowered_value)
        if not match:
            match = re.search(rf"{escaped_alias}[^\n,;.]{{0,80}}(\d+)\s*(?:năm|years?)\b", lowered_value)
    else:
        match = _YEARS_RE.search(lowered_value)
    return int(match.group(1)) * 12 if match else None


_DEGREE_REQUIREMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:ph\.?d|doctorate|tiến\s+sĩ)\b", re.I), "doctorate"),
    (re.compile(r"\b(?:master(?:'s)?|m\.?sc|thạc\s+sĩ)\b", re.I), "master"),
    (re.compile(r"\b(?:bachelor(?:'s)?|b\.?sc|cử\s+nhân|đại\s+học)\b", re.I), "bachelor"),
    (re.compile(r"\b(?:associate|cao\s+đẳng)\b", re.I), "associate"),
)
_LANGUAGE_REQUIREMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:english|tiếng\s+anh)\b", re.I), "en"),
    (re.compile(r"\b(?:vietnamese|tiếng\s+việt)\b", re.I), "vi"),
    (re.compile(r"\b(?:japanese|tiếng\s+nhật)\b", re.I), "ja"),
    (re.compile(r"\b(?:korean|tiếng\s+hàn)\b", re.I), "ko"),
    (re.compile(r"\b(?:chinese|tiếng\s+trung)\b", re.I), "zh"),
    (re.compile(r"\b(?:french|tiếng\s+pháp)\b", re.I), "fr"),
    (re.compile(r"\b(?:german|tiếng\s+đức)\b", re.I), "de"),
)


def _fact_requirements(job_version_id: str, text: str, patterns, kind: str) -> list[dict[str, object]]:
    results: list[dict[str, object]] = []
    for sentence_index, sentence in enumerate(_sentences(text), start=1):
        if re.search(r"không\s+yêu\s+cầu|not\s+required|no\s+.{0,40}required", sentence, re.I):
            continue
        for pattern, normalized in patterns:
            if pattern.search(sentence) is None:
                continue
            lowered = sentence.casefold()
            required = not any(marker in lowered for marker in _PREFERRED_MARKERS)
            results.append({
                "raw": sentence[:1000],
                "normalizedValue": normalized,
                "required": required,
                "evidenceIds": [str(uuid5(
                    _EVIDENCE_NAMESPACE, f"{job_version_id}:{kind}:{normalized}:{sentence_index}",
                ))],
                "confidence": 0.84,
                "confirmedByRecruiter": False,
            })
    return results


def _education_requirements(job_version_id: str, text: str) -> list[dict[str, object]]:
    return _fact_requirements(job_version_id, text, _DEGREE_REQUIREMENTS, "education")


def _language_requirements(job_version_id: str, text: str) -> list[dict[str, object]]:
    return _fact_requirements(job_version_id, text, _LANGUAGE_REQUIREMENTS, "language")


def _family(title: str) -> str:
    return role_family(title)


def _level(title: str) -> str | None:
    return role_level(title)
