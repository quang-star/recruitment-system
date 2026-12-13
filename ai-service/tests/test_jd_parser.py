from identity_fixtures import legacy_id
import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

from app.jd.parser import parse_jd


def test_parser_returns_contract_compatible_canonical_skills() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Senior Backend Engineer",
        "Thiết kế và vận hành các dịch vụ backend.",
        "Java, Kafka và tối thiểu 3 năm kinh nghiệm.",
    )

    schema = json.loads((Path(__file__).parents[2] / "contracts/schemas/parsed-jd-v2.schema.json").read_text())
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(payload)
    assert payload["document"]["parserVersion"] == "rules-v0.4.2+taxonomy-1.0.0"
    assert {skill["raw"] for skill in payload["requirements"]["requiredSkills"]} == {"Java", "Kafka"}
    assert payload["requirements"]["minimumRelevantExperienceMonths"] == 36
    assert payload["responsibilities"]


def test_parser_does_not_invent_unknown_skill_ids() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Platform Engineer",
        "Build reliable services.",
        "Experience with an unknown internal tool.",
    )

    assert payload["requirements"]["requiredSkills"] == []
    assert "NO_CANONICAL_SKILLS" in payload["qualityFlags"]


def test_parser_normalizes_known_aliases_without_duplicate_skill_rows() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Backend Engineer", "Build APIs.", "SpringBoot, Postgres and React.js.",
    )

    skills = payload["requirements"]["requiredSkills"]
    assert {skill["raw"] for skill in skills} == {"SpringBoot", "Postgres", "React.js"}
    assert len({skill["canonicalSkillId"] for skill in skills}) == 3


def test_parser_keeps_required_and_preferred_skills_separate() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Backend Engineer",
        "Build APIs for the platform.",
        "Required: Java and PostgreSQL.\nNice to have: Kafka and Docker.",
    )

    assert {skill["raw"] for skill in payload["requirements"]["requiredSkills"]} == {
        "Java", "PostgreSQL",
    }
    assert {skill["raw"] for skill in payload["requirements"]["preferredSkills"]} == {
        "Kafka", "Docker",
    }


def test_parser_extracts_education_and_language_requirements() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Backend Engineer",
        "Xây dựng dịch vụ backend.",
        "Tốt nghiệp Đại học ngành Công nghệ thông tin. Tiếng Anh tối thiểu B1.",
    )

    assert payload["requirements"]["education"][0]["normalizedValue"] == "bachelor"
    assert payload["requirements"]["languages"][0]["normalizedValue"] == "en"
    assert payload["requirements"]["education"][0]["required"] is True
    assert payload["requirements"]["languages"][0]["required"] is True


def test_parser_normalizes_html_preserving_required_and_preferred_boundaries() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        "Backend Engineer",
        "<p>Xây dựng dịch vụ backend.</p><ul><li><p>Phát triển API.</p></li></ul>",
        "<p><strong>Bắt buộc:</strong></p><ul><li><p>Java</p></li></ul><p><strong>Ưu tiên:</strong></p><ul><li><p>Docker</p></li></ul>",
    )

    assert {skill["raw"] for skill in payload["requirements"]["requiredSkills"]} == {"Java"}
    assert {skill["raw"] for skill in payload["requirements"]["preferredSkills"]} == {"Docker"}
    assert all("<" not in r["raw"] and ">" not in r["raw"] for r in payload["responsibilities"])


def test_negated_degree_requirement_is_not_scored_and_languages_are_not_dropped():
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')), "0" * 64,
        "Backend Engineer", "Build services.",
        "Không yêu cầu bằng đại học. English B2 and Japanese N3 required.",
    )
    assert payload["requirements"]["education"] == []
    assert {item["normalizedValue"] for item in payload["requirements"]["languages"]} == {"en", "ja"}


def test_preferred_words_in_description_do_not_bleed_into_requirements_text():
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')), "0" * 64,
        "Backend Engineer",
        "Môi trường năng động, ưu tiên ứng viên ham học hỏi.",
        "Yêu cầu công việc:\n- Java\n- PostgreSQL",
    )
    assert {skill["raw"] for skill in payload["requirements"]["requiredSkills"]} == {"Java", "PostgreSQL"}
    assert payload["requirements"]["preferredSkills"] == []


def test_minimum_experience_ignores_company_history_phrases():
    jd_id = str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b'))
    with_req = parse_jd(
        jd_id, "0" * 64,
        "Backend Engineer",
        "Founded 15 years ago with 10 năm phát triển hệ thống.",
        "Yêu cầu 2 năm kinh nghiệm Java.",
    )
    assert with_req["requirements"]["minimumRelevantExperienceMonths"] == 24

    history_only = parse_jd(
        jd_id, "0" * 64,
        "Backend Engineer",
        "Founded 15 years ago with 10 năm phát triển hệ thống.",
        "Thành thạo Java và PostgreSQL.",
    )
    assert history_only["requirements"]["minimumRelevantExperienceMonths"] is None


def test_preferred_qualifications_heading_and_inline_preference_and_capitalized_skill_months() -> None:
    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0" * 64,
        "Backend Engineer",
        "Build APIs.",
        (
            "Required Qualifications:\n"
            "- 3 years experience with Java, ưu tiên biết Spring Boot\n"
            "- 2+ years Python\n"
            "Preferred Qualifications:\n"
            "- Docker and Kubernetes"
        ),
    )

    req_by_raw = {s["raw"]: s for s in payload["requirements"]["requiredSkills"]}
    pref_by_raw = {s["raw"]: s for s in payload["requirements"]["preferredSkills"]}
    assert set(req_by_raw) == {"Java", "Python"}
    assert set(pref_by_raw) == {"Spring Boot", "Docker", "Kubernetes"}
    assert req_by_raw["Java"]["minimumMonths"] == 36
    assert req_by_raw["Python"]["minimumMonths"] == 24
    assert all(s["criticality"] == "NORMAL" for s in pref_by_raw.values())


def test_single_line_required_and_preferred_and_nfd_headings_stay_separate() -> None:
    import unicodedata

    payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0" * 64,
        "Backend Engineer",
        "Build APIs.",
        "Required: Java, PostgreSQL. English B2. Bachelor degree. At least 2 years experience. Preferred: Docker.",
    )
    assert {s["raw"] for s in payload["requirements"]["requiredSkills"]} == {"Java", "PostgreSQL"}
    assert {s["raw"] for s in payload["requirements"]["preferredSkills"]} == {"Docker"}
    assert payload["requirements"]["preferredSkills"][0]["criticality"] == "NORMAL"

    short_inline = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0" * 64,
        "Backend Engineer",
        "Build APIs.",
        "Required: Java, preferred: Docker",
    )
    assert {s["raw"] for s in short_inline["requirements"]["requiredSkills"]} == {"Java"}
    assert {s["raw"] for s in short_inline["requirements"]["preferredSkills"]} == {"Docker"}

    nfd_reqs = unicodedata.normalize("NFD", "Bắt buộc: Java\nƯu tiên: Docker")
    nfd_payload = parse_jd(
        str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')),
        "0" * 64,
        "Backend Engineer",
        "Xây dựng hệ thống.",
        nfd_reqs,
    )
    assert {s["raw"] for s in nfd_payload["requirements"]["requiredSkills"]} == {"Java"}
    assert {s["raw"] for s in nfd_payload["requirements"]["preferredSkills"]} == {"Docker"}
