from __future__ import annotations

import re
from typing import Any

from app.extraction.evidence import _page_at
from app.taxonomy.normalizer import normalize_skill, taxonomy

_MAX_WARNINGS = 25

_SECTION_HEADINGS: dict[str, frozenset[str]] = {
    "SUMMARY": frozenset({
        "summary", "profile", "objective", "career objective", "about me",
        "mục tiêu", "mục tiêu nghề nghiệp", "giới thiệu", "tóm tắt", "muc tieu", "gioi thieu",
    }),
    "SKILLS": frozenset({
        "skills", "technical skills", "core skills",
        "kỹ năng", "ky nang", "kỹ năng chuyên môn", "công nghệ",
    }),
    "EXPERIENCE": frozenset({
        "experience", "work experience", "working experience", "work experiences",
        "professional experience", "professional experiences", "employment experience",
        "employment history", "career history", "work history",
        "kinh nghiệm", "kinh nghiệm làm việc", "kinh nghiệm công việc",
        "kinh nghiem", "kinh nghiem lam viec", "kinh nghiem cong viec",
        "quá trình công tác", "qua trinh cong tac",
    }),
    "PROJECTS": frozenset({
        "projects", "personal projects", "key projects",
        "dự án", "du an", "dự án tiêu biểu",
    }),
    "EDUCATION": frozenset({
        "education", "education and training", "educational background",
        "academic background", "academic qualifications", "qualifications",
        "học vấn", "hoc van", "giáo dục", "giao duc", "trình độ học vấn",
    }),
    "LANGUAGES": frozenset({
        "languages", "language", "ngôn ngữ", "ngon ngu", "ngoại ngữ", "ngoai ngu",
    }),
    "CERTIFICATES": frozenset({
        "certificates", "certifications", "chứng chỉ", "chung chi",
    }),
    "ACTIVITIES": frozenset({
        "awards", "honors", "giải thưởng", "giai thuong",
        "activities", "hoạt động", "hoat dong",
    }),
    "IGNORED": frozenset({
        "references", "người tham chiếu", "nguoi tham chieu",
        "contact", "thông tin liên hệ", "personal information", "thông tin cá nhân",
    }),
}

_HEADING_TO_SECTION: dict[str, str] = {
    heading: section
    for section, headings in _SECTION_HEADINGS.items()
    for heading in headings
}

_NON_SKILL_WORDS = frozenset({
    "reactive", "reaction", "docked", "docket", "spring", "springs", "script", "scripts",
    "faster", "fastest", "nested", "next", "types", "typed", "graphic", "graphics",
    "graphs", "elastic", "terrace", "fluent", "spark", "sparks", "swift", "swifts",
    "scale", "scaled", "scales", "flame", "flask", "flasks", "panda", "pandas",
    "torch", "rusty", "ruby", "pearl", "shell", "shells", "native", "cloud",
    "clouds", "action", "actions", "worker", "workers", "stream", "streams",
    "socket", "sockets", "server", "service", "services", "testing", "system",
    "systems", "design", "secure", "security", "cluster", "container", "database",
    "databases", "network", "framework", "language", "languages", "platform",
    "project", "projects", "product", "process", "develop", "developer",
    "engineer", "manager", "version", "control", "message", "messaging",
    "search", "query", "cache", "caching", "monitor", "monitoring", "deploy",
    "deployment", "review", "report", "reports", "support", "client", "clients",
    "mobile", "backend", "frontend", "fullstack", "software", "interface",
    "document", "standard", "relational", "analytics", "analysis", "learning",
    "training", "machine", "models", "modeling", "pipeline", "pipelines",
    "storage", "compute", "virtual", "release", "releases", "feature", "features",
    "microservice", "nodes", "reacts", "reach", "redid",
})

_COMMON_TYPOS: dict[str, str] = {
    # English CV typos
    "experiance": "experience",
    "exprience": "experience",
    "developement": "development",
    "developper": "developer",
    "responsibilty": "responsibility",
    "responsibilites": "responsibilities",
    "managment": "management",
    "eduction": "education",
    "proficent": "proficient",
    "achievment": "achievement",
    "colaboration": "collaboration",
    "comunication": "communication",
    "enviroment": "environment",
    "maintainance": "maintenance",
    "perfromance": "performance",
    "architecure": "architecture",
    "implemetation": "implementation",
    "optimzation": "optimization",
    "microserivces": "microservices",
    "databse": "database",
    "algoritm": "algorithm",
    "certficate": "certificate",
    "bacheler": "bachelor",
    "univeristy": "university",
    "langauge": "language",
    "intership": "internship",
    "profesional": "professional",
    "succesful": "successful",
    "knowlege": "knowledge",
    "tecnology": "technology",
    "applicaton": "application",
    "documenation": "documentation",
    "requirment": "requirement",
    "framewrok": "framework",
    "programing": "programming",
    "enginer": "engineer",
    "sofware": "software",
    "sytem": "system",
    "projcet": "project",
    # Vietnamese Telex slip-ups
    "nghieem": "nghiệm",
    "nghiemj": "nghiệm",
    "trieen": "triển",
    "trienr": "triển",
    "duwj": "dự",
    "heej": "hệ",
    "thoongs": "thống",
    "kyx": "kỹ",
    "nawng": "năng",
    "chuyeen": "chuyên",
    "ungws": "ứng",
    "dungj": "dụng",
    "thieets": "thiết",
    "kees": "kế",
    "kierm": "kiểm",
    "quarn": "quản",
    "hojc": "học",
    "vaans": "vấn",
    "chuwngs": "chứng",
    "ngoon": "ngôn",
    "nghiepj": "nghiệp",
}

_VIETNAMESE_REDUPLICATIVES = frozenset({
    "nhỏ", "xa", "từ", "dần", "thường", "vừa", "nhẹ", "chậm", "gần", "đều",
    "lần", "ngày", "từng", "mỗi", "sao", "khác", "cao", "lâu", "nhiều", "ít",
})

_CONTACT_LINE_RE = re.compile(r"@|https?://|www\.", re.I)
_REPEATED_WORD_RE = re.compile(r"(?<!\w)([^\W\d_]{2,})[ \t]+\1(?!\w)", re.I)
_WORD_RE = re.compile(r"[^\W\d_]+")
_SKILL_TOKEN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9+#.-]*[A-Za-z0-9]|[A-Za-z0-9]+")
_SKILL_SPLIT_RE = re.compile(r"[,;|•/\n]")
_SKILL_SECTIONS = frozenset({"SKILLS"})
_PROSE_SKILL_SECTIONS = frozenset({"EXPERIENCE", "PROJECTS", "SUMMARY", "GENERAL"})
_VERSIONED_SKILL_RE = re.compile(r"^([A-Za-z+#.-]+?)\d+(?:\.\d+)*$")


def _heading_section(line: str) -> str | None:
    cleaned = re.sub(r"\s+", " ", line.strip().rstrip(":-–— ")).casefold()
    return _HEADING_TO_SECTION.get(cleaned)


def _split_heading_line(line: str) -> tuple[str | None, str]:
    section = _heading_section(line)
    if section is not None:
        return section, ""
    if ":" in line:
        prefix, rest = line.split(":", 1)
        if len(prefix.strip()) <= 40:
            section = _heading_section(prefix)
            if section is not None:
                return section, rest
    return None, line


def _damerau_levenshtein(source: str, target: str) -> int:
    len_s = len(source)
    len_t = len(target)
    if source == target:
        return 0
    if len_s == 0:
        return len_t
    if len_t == 0:
        return len_s
    dp = [[0] * (len_t + 1) for _ in range(len_s + 1)]
    for i in range(len_s + 1):
        dp[i][0] = i
    for j in range(len_t + 1):
        dp[0][j] = j
    for i in range(1, len_s + 1):
        for j in range(1, len_t + 1):
            cost = 0 if source[i - 1] == target[j - 1] else 1
            best = min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost,
            )
            if (
                i > 1
                and j > 1
                and source[i - 1] == target[j - 2]
                and source[i - 2] == target[j - 1]
            ):
                best = min(best, dp[i - 2][j - 2] + 1)
            dp[i][j] = best
    return dp[len_s][len_t]


def _normalize_ocr_homoglyphs(value: str) -> str:
    return value.replace("0", "o").replace("1", "l")


def _suggest_skill(candidate: str, *, is_ocr: bool = False) -> str | None:
    cleaned = candidate.strip(" \t.,;:()[]{}\"'")
    if not cleaned or len(cleaned) > 40 or cleaned.isdigit():
        return None
    if cleaned.casefold() in _NON_SKILL_WORDS:
        return None
    if normalize_skill(cleaned) is not None:
        return None
    ver_match = _VERSIONED_SKILL_RE.match(cleaned)
    if ver_match and normalize_skill(ver_match.group(1)) is not None:
        return None
    norm_cand = _normalize_ocr_homoglyphs(cleaned.casefold()) if is_ocr else cleaned.casefold()
    if len(norm_cand) < 4:
        return None

    best_dist: int | None = None
    best_canonicals: set[str] = set()
    for alias, _stable_id, canonical_name in taxonomy().search_aliases:
        if len(alias) < 5:
            continue
        max_len = max(len(norm_cand), len(alias))
        len_diff = abs(len(norm_cand) - len(alias))
        if len(alias) <= 7:
            if len_diff > 1 or norm_cand[0] != alias[0]:
                continue
            dist = _damerau_levenshtein(norm_cand, alias)
            if dist > 1:
                continue
        else:
            if len_diff > 2:
                continue
            same_first = norm_cand[0] == alias[0]
            transposed_first = len(norm_cand) >= 2 and norm_cand[:2] == alias[1] + alias[0]
            if not same_first and not transposed_first:
                continue
            dist = _damerau_levenshtein(norm_cand, alias)
            if dist > 2 or (1.0 - dist / max_len) < 0.80:
                continue
        if best_dist is None or dist < best_dist:
            best_dist = dist
            best_canonicals = {canonical_name}
        elif dist == best_dist:
            best_canonicals.add(canonical_name)

    if best_dist is not None and len(best_canonicals) == 1:
        return next(iter(best_canonicals))
    return None


def _skill_candidates(line: str, section: str) -> list[tuple[str, int]]:
    candidates: list[tuple[str, int]] = []
    if section in _SKILL_SECTIONS:
        cursor = 0
        for raw_segment in _SKILL_SPLIT_RE.split(line):
            seg_start = cursor
            cursor += len(raw_segment) + 1
            sub_cursor = seg_start
            # Handle inline category labels like "Backend: Kubernets, PostgrSQL".
            sub_parts = raw_segment.split(":", 1)
            if len(sub_parts) == 2:
                sub_cursor += len(sub_parts[0]) + 1
                segment = sub_parts[1]
            else:
                segment = raw_segment
            stripped = segment.strip(" \t.-•()[]{}\"'")
            if stripped and not stripped.isdigit():
                offset = sub_cursor + max(0, segment.find(stripped))
                candidates.append((stripped, offset))
                if " " in stripped and normalize_skill(stripped) is None:
                    for match in _SKILL_TOKEN_RE.finditer(segment):
                        tok = match.group(0).strip(".")
                        if len(tok) >= 5 and tok.casefold() not in _NON_SKILL_WORDS:
                            candidates.append((tok, sub_cursor + match.start()))
    elif section in _PROSE_SKILL_SECTIONS:
        for match in _SKILL_TOKEN_RE.finditer(line):
            tok = match.group(0).strip(".")
            if len(tok) >= 6:
                candidates.append((tok, match.start()))
    return candidates


def detect_spelling_warnings(
    text: str,
    pages: list[str] | None = None,
    *,
    is_ocr: bool = False,
) -> list[dict[str, Any]]:
    """Detect section-aware CV spelling/typo suggestions without modifying parsed text."""
    if not text or not text.strip():
        return []

    lines = text.splitlines(keepends=True)
    has_headings = any(_split_heading_line(line)[0] is not None for line in lines)
    current_section: str | None = None if has_headings else "GENERAL"

    warnings: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str]] = set()
    line_offset = 0

    def emit(kind: str, section: str, token: str, suggestion: str | None, abs_offset: int) -> None:
        if len(warnings) >= _MAX_WARNINGS:
            return
        clean_token = token.strip()[:80]
        if not clean_token:
            return
        clean_suggestion = suggestion.strip()[:120] if suggestion else None
        key = (section, kind, clean_token.casefold(), (clean_suggestion or "").casefold())
        if key in seen:
            return
        seen.add(key)
        warnings.append({
            "kind": kind,
            "section": section,
            "page": _page_at(abs_offset, pages),
            "token": clean_token,
            "suggestion": clean_suggestion,
            "fromOcr": is_ocr,
        })

    for raw_line in lines:
        raw_no_eol = raw_line.rstrip("\r\n")
        detected, remainder = _split_heading_line(raw_no_eol)
        if detected is not None:
            current_section = detected
            if not remainder.strip():
                line_offset += len(raw_line)
                continue
            scan_offset = line_offset + (len(raw_no_eol) - len(remainder))
            line = remainder
        else:
            scan_offset = line_offset
            line = raw_no_eol

        if current_section is None or current_section == "IGNORED" or not line.strip() or _CONTACT_LINE_RE.search(line):
            line_offset += len(raw_line)
            continue

        # 1. Skill typos
        for candidate, rel_offset in _skill_candidates(line, current_section):
            suggestion = _suggest_skill(candidate, is_ocr=is_ocr)
            if suggestion is not None:
                emit("SKILL_TYPO", current_section, candidate, suggestion, scan_offset + rel_offset)

        # 2. Common English / Vietnamese Telex CV typos
        for match in _WORD_RE.finditer(line):
            word = match.group(0)
            suggestion = _COMMON_TYPOS.get(word.casefold())
            if suggestion is not None:
                emit("COMMON_TYPO", current_section, word, suggestion, scan_offset + match.start())

        # 3. Repeated adjacent words
        for match in _REPEATED_WORD_RE.finditer(line):
            word = match.group(1)
            if word.casefold() in _VIETNAMESE_REDUPLICATIVES:
                continue
            emit("REPEATED_WORD", current_section, match.group(0), None, scan_offset + match.start())

        line_offset += len(raw_line)
        if len(warnings) >= _MAX_WARNINGS:
            break

    return warnings
