from __future__ import annotations
from identity_fixtures import legacy_id, new_id

import copy
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.cv.api import UpdateParsedCvRequest, _validate_user_payload
from app.cv.repository import ParsedCvRevisionRecord, ParsedCvRevisionRepository
from app.shared.api import ApiContractError


EXAMPLE = Path(__file__).resolve().parents[2] / "contracts" / "examples" / "parsed-cv-v2.example.json"
CV_VERSION_ID = int(str(legacy_id('779494ac-c858-4570-a884-6e88423b8e2b')))


def payload() -> dict:
    value = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    value["document"]["cvVersionId"] = str(CV_VERSION_ID)
    return value


def details_payload() -> dict:
    value = payload()
    common = {"evidenceIds": [str(uuid4())], "confidence": 0.8}
    value["education"] = [{**common, "institutionRedacted": None, "degreeLevel": "BACHELOR",
                           "fieldOfStudy": "Computer Science", "startMonth": None, "endMonth": None}]
    value["projects"] = [{**common, "name": "Recruitment portal", "description": "Build Java services", "skillIds": []}]
    value["certificates"] = [{**common, "name": "AWS Certified Developer", "issuer": None, "issuedMonth": None}]
    return value


def test_user_cannot_replace_parser_owned_evidence_locations():
    prior = payload()
    prior["evidence"] = [{"id": str(uuid4()), "page": 1, "start": 2, "end": 6}]
    value = copy.deepcopy(prior)
    value["evidence"][0]["page"] = 999
    assert _validate_user_payload(CV_VERSION_ID, value, prior)["evidence"] == prior["evidence"]


@pytest.mark.parametrize("section,field,changed", [
    ("experiences", "titleRaw", "Unrelated role"),
    ("education", "degreeLevel", "DOCTORATE"),
    ("languages", "proficiency", "C2"),
    ("projects", "description", "Unrelated project"),
    ("certificates", "issuer", "Unrelated issuer"),
])
def test_changed_cv_details_cannot_reuse_source_evidence(section, field, changed):
    prior = details_payload()
    value = copy.deepcopy(prior)
    value[section][0][field] = changed
    validated = _validate_user_payload(CV_VERSION_ID, value, prior)
    assert validated[section][0]["evidenceIds"] == []


def test_unchanged_cv_details_inherit_only_prior_evidence_even_when_reordered():
    prior = details_payload()
    value = copy.deepcopy(prior)
    for section in ("experiences", "education", "languages", "projects", "certificates"):
        value[section].reverse()
        for item in value[section]:
            item["evidenceIds"] = [str(uuid4())]
    validated = _validate_user_payload(CV_VERSION_ID, value, prior)
    for section in ("experiences", "education", "languages", "projects", "certificates"):
        assert [item["evidenceIds"] for item in validated[section]] == [
            item["evidenceIds"] for item in reversed(prior[section])
        ]


def test_editor_rejects_reversed_work_dates():
    value = payload()
    value["experiences"][0].update(startMonth="2025-12", endMonth="2024-01", isCurrent=False)
    with pytest.raises(ApiContractError):
        _validate_user_payload(CV_VERSION_ID, value)


def test_user_payload_confirms_skills_from_the_prior_owned_revision() -> None:
    prior = payload()
    value = copy.deepcopy(prior)
    value["skills"][0].pop("provenance", None)

    validated = _validate_user_payload(CV_VERSION_ID, value, prior)

    assert validated["skills"][0]["provenance"] == "USER_CONFIRMED"
    assert validated["skills"][1]["provenance"] == "USER_CONFIRMED"
    assert validated["skills"][0]["evidenceIds"] == prior["skills"][0]["evidenceIds"]


def test_user_payload_normalizes_known_skill_and_preserves_unknown_as_pending() -> None:
    value = payload()
    value["skills"] = [
        {
            "raw": "ReactJS", "canonicalSkillId": None, "normalizationStatus": "UNRESOLVED",
            "evidenceIds": [], "confidence": 1, "provenance": "USER_ASSERTED",
        },
        {
            "raw": "InternalPlatformX", "canonicalSkillId": None,
            "normalizationStatus": "UNRESOLVED", "evidenceIds": [], "confidence": 1,
            "provenance": "USER_ASSERTED",
        },
    ]

    validated = _validate_user_payload(CV_VERSION_ID, value)

    assert validated["skills"][0]["normalizationStatus"] == "KNOWN"
    assert validated["skills"][0]["canonicalSkillId"] == str(legacy_id('d4f49f3b-a28e-5fd3-b558-94beba4054c0'))
    assert validated["skills"][1]["normalizationStatus"] == "PENDING"
    assert validated["skills"][1]["canonicalSkillId"] is None
    assert all(skill["provenance"] == "USER_ASSERTED" for skill in validated["skills"])
    assert all(skill["evidenceIds"] == [] for skill in validated["skills"])


def test_new_skill_cannot_forge_parser_evidence_or_provenance() -> None:
    prior = payload()
    value = payload()
    value["skills"] = [{
        "raw": "ReactJS",
        "canonicalSkillId": str(legacy_id('d4f49f3b-a28e-5fd3-b558-94beba4054c0')),
        "normalizationStatus": "KNOWN",
        "evidenceIds": ["f851769d-9cdd-4dd2-a34a-157608f2432e"],
        "confidence": 1,
        "provenance": "USER_CONFIRMED",
    }]

    validated = _validate_user_payload(CV_VERSION_ID, value, prior)

    assert validated["skills"][0]["provenance"] == "USER_ASSERTED"
    assert validated["skills"][0]["evidenceIds"] == []


@pytest.mark.parametrize("mutation", [
    lambda value: value.update(schemaVersion="parsed-cv/0.9"),
    lambda value: value["document"].update(cvVersionId=str(legacy_id('d1e9d7cb-15d0-4bc7-b6e4-bf5ce3e8ea89'))),
    lambda value: value.pop("summary"),
])
def test_user_payload_rejects_inconsistent_payload(mutation) -> None:
    value = copy.deepcopy(payload())
    mutation(value)

    with pytest.raises(ApiContractError):
        _validate_user_payload(CV_VERSION_ID, value)


def test_update_requires_the_latest_owned_revision_id() -> None:
    with pytest.raises(ValidationError):
        UpdateParsedCvRequest.model_validate({
            "cvId": str(new_id()),
            "payload": payload(),
        })


def test_confirmation_rejects_a_stale_revision() -> None:
    latest_id = new_id()
    latest = ParsedCvRevisionRecord(
        id=latest_id,
        cv_version_id=CV_VERSION_ID,
        owner_user_id=new_id(),
        revision_number=2,
        source_hash="a" * 64,
        payload=payload(),
        status="PARSED",
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        version=0,
    )
    repository = ParsedCvRevisionRepository(_ScalarSession(latest))

    with pytest.raises(ValueError, match="stale"):
        repository.confirm(CV_VERSION_ID, latest.owner_user_id, new_id(), latest.owner_user_id)


def test_confirmation_and_supersede_respect_timestamp_constraint_under_clock_rollback() -> None:
    from sqlalchemy import CheckConstraint, MetaData, create_engine
    from sqlalchemy.orm import Session
    from app.cv.repository import ParsedCvHeadRecord

    engine = create_engine("sqlite://")
    metadata = MetaData()
    rev_table = ParsedCvRevisionRecord.__table__.to_metadata(metadata)
    rev_table.append_constraint(CheckConstraint("updated_at >= created_at", name="ck_parsed_cv_revisions_timestamps"))
    ParsedCvHeadRecord.__table__.to_metadata(metadata)
    metadata.create_all(engine)
    future = datetime(2100, 1, 2, 9)
    owner = new_id()
    try:
        with Session(engine) as session:
            rev1 = ParsedCvRevisionRecord(
                id=1, cv_version_id=CV_VERSION_ID, owner_user_id=owner,
                revision_number=1, source_hash="a" * 64, payload=payload(),
                status="PARSED", created_at=future, updated_at=future, version=0,
            )
            session.add(rev1)
            session.commit()
            confirmed1 = ParsedCvRevisionRepository(session).confirm(CV_VERSION_ID, owner, rev1.id, owner)
            session.commit()
            assert confirmed1.confirmed_at is not None
            assert confirmed1.confirmed_at.astimezone(UTC) >= future.astimezone(UTC)
            rev2 = ParsedCvRevisionRecord(
                id=2, cv_version_id=CV_VERSION_ID, owner_user_id=owner,
                revision_number=2, source_hash="b" * 64, payload=payload(),
                status="PARSED", created_at=future, updated_at=future, version=0,
            )
            session.add(rev2)
            session.commit()
            confirmed2 = ParsedCvRevisionRepository(session).confirm(CV_VERSION_ID, owner, rev2.id, owner)
            session.commit()
            assert confirmed2.confirmed_at is not None
            assert confirmed2.confirmed_at.astimezone(UTC) >= future.astimezone(UTC)
    finally:
        engine.dispose()


class _ScalarSession:
    def __init__(self, value) -> None:
        self.value = value

    def scalar(self, _statement):
        return self.value


def test_null_or_invalid_confidence_on_known_skill_does_not_crash() -> None:
    value = payload()
    value["skills"][0]["confidence"] = None
    validated = _validate_user_payload(CV_VERSION_ID, value)
    assert validated["skills"][0]["confidence"] == 0.95

    bad = payload()
    bad["skills"][0]["confidence"] = "not-a-number"
    with pytest.raises(ApiContractError) as exc:
        _validate_user_payload(CV_VERSION_ID, bad)
    assert exc.value.status_code == 422
