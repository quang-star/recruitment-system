from io import BytesIO
import json
from pathlib import Path

from identity_fixtures import legacy_id
from jsonschema import Draft202012Validator, FormatChecker
from pypdf import PdfWriter

from app.cv.parser import parse_pdf
from app.cv.spelling import detect_spelling_warnings


def test_detects_skill_typos_with_section_and_page():
    page1 = "Nguyen Van A\nSkills\nKubernets, PostgrSQL, Docker\n"
    page2 = "Projects\nBuilt Typescipt dashboard\n"
    text = f"{page1}\n{page2}"
    warnings = detect_spelling_warnings(text, pages=[page1, page2])

    by_token = {w["token"]: w for w in warnings}
    assert by_token["Kubernets"] == {
        "kind": "SKILL_TYPO",
        "section": "SKILLS",
        "page": 1,
        "token": "Kubernets",
        "suggestion": "Kubernetes",
        "fromOcr": False,
    }
    assert by_token["PostgrSQL"]["section"] == "SKILLS"
    assert by_token["PostgrSQL"]["suggestion"] == "PostgreSQL"
    assert by_token["Typescipt"]["section"] == "PROJECTS"
    assert by_token["Typescipt"]["page"] == 2
    assert by_token["Typescipt"]["suggestion"] == "TypeScript"


def test_ignores_personal_header_and_references_section():
    text = (
        "Experiance Nguyen Kubernets\n"
        "contact@experiance.local\n"
        "https://developement.example.com\n"
        "Summary\n"
        "Backend engineer.\n"
        "References\n"
        "Mr. Experiance Kubernets\n"
    )
    warnings = detect_spelling_warnings(text)
    assert warnings == []


def test_no_false_positives_on_short_it_terms_and_ordinary_english_words():
    text = (
        "Skills\n"
        "Go, Git, SQL, Java, Rust, CSS, Vue, C#\n"
        "Experience\n"
        "Worked on reactive testing, spring release, server monitoring, and cloud deployment.\n"
    )
    warnings = detect_spelling_warnings(text)
    assert warnings == []


def test_detects_common_cv_typos_and_repeated_words_while_keeping_reduplicatives():
    text = (
        "Experience\n"
        "3 years of experiance in software developement and nghieem thu.\n"
        "Built the the service dần dần and và và deployed.\n"
    )
    warnings = detect_spelling_warnings(text)
    tokens = {(w["kind"], w["token"], w["suggestion"], w["section"]) for w in warnings}
    assert ("COMMON_TYPO", "experiance", "experience", "EXPERIENCE") in tokens
    assert ("COMMON_TYPO", "developement", "development", "EXPERIENCE") in tokens
    assert ("COMMON_TYPO", "nghieem", "nghiệm", "EXPERIENCE") in tokens
    assert ("REPEATED_WORD", "the the", None, "EXPERIENCE") in tokens
    assert ("REPEATED_WORD", "và và", None, "EXPERIENCE") in tokens
    assert not any("dần" in w["token"] for w in warnings)


def test_parse_pdf_emits_schema_valid_spelling_warnings_and_ocr_flag():
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = BytesIO()
    writer.write(buf)

    ocr_text = (
        "Skills\n"
        "Kubernets, Java\n"
        "Experience\n"
        "Backend developement with strong experiance in API design.\n"
    )
    payload = parse_pdf(
        str(legacy_id("779494ac-c858-4570-a884-6e88423b8e2b")),
        "0cb83583181fc5bdb09aa37cf82ab5f89e7438e88925de3e6e1f0f0eddb76382",
        buf.getvalue(),
        ocr_enabled=True,
        ocr_extractor=lambda *_args: ocr_text,
    )

    schema = json.loads(
        (Path(__file__).parents[2] / "contracts/schemas/parsed-cv-v2.schema.json")
        .read_text(encoding="utf-8")
    )
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(payload)
    warnings = payload["spellingWarnings"]
    assert len(warnings) >= 3
    assert all(w["fromOcr"] is True for w in warnings)
    assert any(w["section"] == "SKILLS" and w["suggestion"] == "Kubernetes" for w in warnings)


def test_skips_versioned_skills_common_prose_and_scans_inline_headings():
    text = (
        "Skills: Kubernets, python3, mysql8, postgres16, springboot3, Kubernetes nodes\n"
        "Experience\n"
        "Built microservice architecture and reacts cleanly to load.\n"
    )
    warnings = detect_spelling_warnings(text, is_ocr=False)
    assert len(warnings) == 1
    assert warnings[0]["section"] == "SKILLS"
    assert warnings[0]["token"] == "Kubernets"
    assert warnings[0]["suggestion"] == "Kubernetes"
