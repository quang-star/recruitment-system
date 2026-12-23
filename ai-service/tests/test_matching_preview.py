from identity_fixtures import new_id
from datetime import UTC, datetime
from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool
from sqlalchemy.orm import sessionmaker

from app.cv.repository import ParsedCvRevisionRecord, ParsedCvHeadRecord
from app.jd.repository import ParsedJdRevisionRecord, ParsedJdHeadRecord
from app.matching.api import get_jd_preview_verifier, router
from app.shared.api import install_api_conventions
from app.shared.database import Base, get_session
from app.shared.security import AuthenticatedPrincipal, require_access_token


@pytest.fixture
def test_setup():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    actor_id = new_id()
    cv_version_id = new_id()
    job_version_id = new_id()

    with session_factory() as session:
        # Seed confirmed CV revision owned by actor_id
        cv_rec = ParsedCvRevisionRecord(
            id=new_id(),
            cv_version_id=cv_version_id,
            owner_user_id=actor_id,
            revision_number=1,
            source_hash="sha256cv",
            created_at=datetime.now(UTC), updated_at=datetime.now(UTC),
            payload={
                "document": {"taxonomyVersion": "1.0.0"},
                "skills": [
                    {"raw": "Java", "canonicalSkillId": "s-java", "normalizationStatus": "KNOWN", "evidenceIds": ["e1"], "confidence": 0.9, "provenance": "EXTRACTED"},
                    {"raw": "Spring Boot", "canonicalSkillId": "s-spring", "normalizationStatus": "KNOWN", "evidenceIds": ["e2"], "confidence": 0.9, "provenance": "EXTRACTED"},
                ],
                "experiences": [
                    {
                        "titleRaw": "Backend Developer",
                        "titleCanonical": "backend-developer",
                        "startMonth": "2023-01",
                        "endMonth": "2025-01",
                        "isCurrent": False,
                        "responsibilities": ["Develop microservices in Java"],
                        "skillIds": ["s-java", "s-spring"],
                        "evidenceIds": ["e1"],
                        "confidence": 0.8,
                    }
                ],
                "summary": {"totalExperienceMonths": 24, "overallConfidence": 0.9, "qualityFlags": []},
            },
            status="CONFIRMED",
            version=1,
        )
        session.add(cv_rec)
        session.flush()

        cv_head = ParsedCvHeadRecord(
            cv_version_id=cv_version_id,
            revision_id=cv_rec.id,
            confirmed_by=actor_id,
            confirmed_at=datetime.now(UTC),
            version=1,
        )
        session.add(cv_head)

        # Seed confirmed JD revision
        jd_rec = ParsedJdRevisionRecord(
            id=new_id(),
            job_id=new_id(),
            job_version_id=job_version_id,
            owner_user_id=new_id(),
            revision_number=1,
            source_hash="sha256jd",
            created_at=datetime.now(UTC), updated_at=datetime.now(UTC),
            payload={
                "document": {"jobVersionId": str(job_version_id), "taxonomyVersion": "1.0.0"},
                "title": {"raw": "Senior Backend Engineer", "canonicalFamily": "backend-developer", "level": "senior", "confidence": 0.9, "evidenceIds": []},
                "requirements": {
                    "requiredSkills": [
                        {"raw": "Java", "canonicalSkillId": "s-java", "normalizationStatus": "KNOWN", "criticality": "CRITICAL", "minimumMonths": 12, "evidenceIds": [], "confidence": 0.9, "confirmedByRecruiter": True},
                        {"raw": "Kafka", "canonicalSkillId": "s-kafka", "normalizationStatus": "KNOWN", "criticality": "CRITICAL", "minimumMonths": 12, "evidenceIds": [], "confidence": 0.9, "confirmedByRecruiter": True},
                    ],
                    "preferredSkills": [],
                    "minimumRelevantExperienceMonths": 24,
                    "education": [],
                    "languages": [],
                },
                "responsibilities": [],
                "overallConfidence": 0.9,
                "qualityFlags": [],
            },
            status="CONFIRMED",
            confirmed_by=new_id(),
            version=1,
        )
        session.add(jd_rec)
        session.flush()

        jd_head = ParsedJdHeadRecord(
            job_version_id=job_version_id,
            revision_id=jd_rec.id,
            confirmed_by=new_id(),
            confirmed_at=datetime.now(UTC),
            version=1,
        )
        session.add(jd_head)
        session.commit()

    app = FastAPI()
    install_api_conventions(app)
    app.include_router(router)

    def override_session():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_session] = override_session
    principal_holder = {"principal": AuthenticatedPrincipal(actor_id, ("CANDIDATE",))}
    app.dependency_overrides[require_access_token] = lambda: principal_holder["principal"]
    app.dependency_overrides[get_jd_preview_verifier] = lambda: (lambda *_args: None)

    return TestClient(app), actor_id, cv_version_id, job_version_id, session_factory, principal_holder


def test_matching_preview_returns_score_and_summary(test_setup):
    client, actor_id, cv_version_id, job_version_id, *_ = test_setup

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert "finalScore" in data
    assert data["cvVersionId"] == str(cv_version_id)
    assert data["jobVersionId"] == str(job_version_id)
    assert data["status"] in ("COMPLETED", "DEGRADED", "INSUFFICIENT_DATA")

    summary = data["summary"]
    assert "matchLevel" in summary
    assert "headline" in summary
    assert "advice" in summary
    assert "supportedSkills" in summary
    assert "missingSkills" in summary
    assert "Java" in summary["supportedSkills"] or "s-java" in summary["supportedSkills"]
    assert "Kafka" in summary["missingSkills"] or "s-kafka" in summary["missingSkills"]


def test_matching_preview_rejects_unowned_cv(test_setup):
    client, actor_id, cv_version_id, job_version_id, *_ = test_setup
    unowned_cv_id = new_id()

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(unowned_cv_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 404
    assert resp.json()["code"] == "CV_NOT_FOUND"


def test_matching_preview_counts_uncertain_required_skills(test_setup, monkeypatch):
    from dataclasses import replace

    client, _, cv_version_id, job_version_id, *_ = test_setup
    from app.matching import api

    original = api.compute_match

    def compute(*args, **kwargs):
        result = original(*args, **kwargs)
        return replace(result, claims=[
            {"type": "SUPPORTED", "label": "Java"},
            {"type": "UNCERTAIN", "label": "Kafka"},
            {"type": "MISSING", "label": "Docker"},
        ])

    monkeypatch.setattr(api, "compute_match", compute)
    response = client.post("/api/v2/matching-requests/preview", json={
        "cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id),
    })
    assert response.status_code == 200
    summary = response.json()["summary"]
    assert summary["totalRequiredSkills"] == 3
    assert summary["matchedRequiredSkills"] == 1
    assert summary["missingSkills"] == ["Docker"]
    assert summary["uncertainSkills"] == ["Kafka"]
    assert response.json()["explanation"]["claims"][1]["type"] == "UNCERTAIN"


@pytest.mark.parametrize("confirmed_owner", [None, "other"])
def test_matching_preview_requires_the_users_confirmed_cv_revision(test_setup, monkeypatch, confirmed_owner):
    from dataclasses import replace
    from app.cv.repository import ParsedCvRevisionRepository

    client, _, cv_version_id, job_version_id, *_ = test_setup
    original = ParsedCvRevisionRepository.find_confirmed

    def find_confirmed(self, version_id):
        revision = original(self, version_id)
        return None if confirmed_owner is None else replace(revision, owner_user_id=new_id())

    monkeypatch.setattr(ParsedCvRevisionRepository, "find_confirmed", find_confirmed)
    response = client.post("/api/v2/matching-requests/preview", json={
        "cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id),
    })
    assert response.status_code == 409
    assert response.json()["code"] == "CV_NOT_CONFIRMED"


def test_matching_preview_without_required_skills_uses_cautious_headline(test_setup, monkeypatch):
    from dataclasses import replace

    client, _, cv_version_id, job_version_id, *_ = test_setup
    from app.matching import api

    original = api.compute_match

    def compute(*args, **kwargs):
        return replace(original(*args, **kwargs), final_score=100.0, status="DEGRADED",
                       quality_flags=["NO_REQUIRED_SKILLS"], claims=[])

    monkeypatch.setattr(api, "compute_match", compute)
    response = client.post("/api/v2/matching-requests/preview", json={
        "cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id),
    })
    summary = response.json()["summary"]
    assert summary["matchLevel"] == "EXCELLENT"
    assert "chỉ mang tính tham khảo" in summary["headline"]


def test_matching_preview_rejects_nonexistent_jd(test_setup):
    client, actor_id, cv_version_id, job_version_id, *_ = test_setup
    unknown_job_id = new_id()

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(unknown_job_id)},
    )
    assert resp.status_code == 404
    assert resp.json()["code"] == "JD_NOT_FOUND"


def test_matching_preview_exposes_v7_penalty_confidence_without_inflating_required_skill_counts(test_setup):
    client, _, cv_version_id, job_version_id, *_ = test_setup
    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["algorithmVersion"] == "baseline-v7"
    assert body["summary"]["totalRequiredSkills"] == 2
    assert body["summary"]["matchedRequiredSkills"] == 1
    assert body["explanation"]["penaltyVersion"] == "penalty-v1"
    assert body["explanation"]["penalty"] == 7.5
    assert 0 < body["explanation"]["confidence"] <= 1.0
    assert any(c.get("component") == "EXPERIENCE" for c in body["explanation"]["claims"])


def test_matching_preview_requires_candidate_role(test_setup):
    client, _, cv_version_id, job_version_id, _, principal_holder = test_setup
    principal_holder["principal"] = AuthenticatedPrincipal(new_id(), ("RECRUITER",))
    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 403
    assert resp.json()["code"] == "FORBIDDEN"


def test_matching_preview_rejects_outside_it_jobs(test_setup):
    from app.matching.shadow import register_job_domain

    client, _, cv_version_id, job_version_id, session_factory, _ = test_setup
    with session_factory() as session:
        register_job_domain(session, job_version_id, "OUTSIDE_IT")
        session.commit()

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 409
    assert resp.json()["code"] == "JOB_MATCHING_UNSUPPORTED"


def test_matching_preview_degraded_advice_is_cautious_and_uses_published_taxonomy_version(test_setup, monkeypatch):
    from dataclasses import replace
    from app.matching import api
    from app.taxonomy.catalog import SkillCatalogRecord, seed_skills

    client, _, cv_version_id, job_version_id, session_factory, _ = test_setup
    with session_factory() as session:
        session.add(SkillCatalogRecord(id=1, version=2, published_version=2, skills=seed_skills()))
        session.commit()

    original = api.compute_match

    def compute(*args, **kwargs):
        return replace(original(*args, **kwargs), final_score=90.0, status="DEGRADED",
                       quality_flags=["NO_REQUIRED_SKILLS"], claims=[])

    monkeypatch.setattr(api, "compute_match", compute)
    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["taxonomyVersion"] == "1.0.2"
    assert "Hãy tự tin ứng tuyển ngay!" not in body["summary"]["advice"]
    assert "chưa xác định rõ kỹ năng bắt buộc" in body["summary"]["advice"]


def test_matching_preview_reports_related_skill_advice(test_setup):
    client, actor_id, _, _, session_factory, _ = test_setup
    cv_ver_id = new_id()
    job_ver_id = new_id()
    with session_factory() as session:
        cv_rec = ParsedCvRevisionRecord(
            id=new_id(),
            cv_version_id=cv_ver_id,
            owner_user_id=actor_id,
            revision_number=1,
            source_hash="sha256cv-rel",
            created_at=datetime.now(UTC), updated_at=datetime.now(UTC),
            payload={
                "document": {"taxonomyVersion": "1.0.0"},
                "skills": [
                    {"raw": "Spring Boot", "canonicalSkillId": "2", "normalizationStatus": "KNOWN",
                     "evidenceIds": ["e-sb"], "confidence": 0.9, "provenance": "EXTRACTED"},
                ],
                "evidence": [{"id": "e-sb", "page": 1, "start": 0, "end": 11}],
                "experiences": [],
                "summary": {"totalExperienceMonths": 12, "overallConfidence": 0.9, "qualityFlags": []},
            },
            status="CONFIRMED",
            version=1,
        )
        session.add(cv_rec)
        session.flush()
        session.add(ParsedCvHeadRecord(
            cv_version_id=cv_ver_id, revision_id=cv_rec.id,
            confirmed_by=actor_id, confirmed_at=datetime.now(UTC), version=1,
        ))
        jd_rec = ParsedJdRevisionRecord(
            id=new_id(),
            job_id=new_id(),
            job_version_id=job_ver_id,
            owner_user_id=new_id(),
            revision_number=1,
            source_hash="sha256jd-rel",
            created_at=datetime.now(UTC), updated_at=datetime.now(UTC),
            payload={
                "document": {"jobVersionId": str(job_ver_id), "taxonomyVersion": "1.0.0"},
                "title": {"raw": "Backend Developer", "canonicalFamily": "BACKEND", "confidence": 0.9, "evidenceIds": []},
                "requirements": {
                    "requiredSkills": [
                        {"raw": "Java", "canonicalSkillId": "1", "normalizationStatus": "KNOWN",
                         "criticality": "CRITICAL", "evidenceIds": [], "confidence": 0.9, "confirmedByRecruiter": True},
                    ],
                    "preferredSkills": [],
                    "minimumRelevantExperienceMonths": None,
                    "education": [],
                    "languages": [],
                },
                "responsibilities": [],
                "overallConfidence": 0.9,
                "qualityFlags": [],
            },
            status="CONFIRMED",
            confirmed_by=new_id(),
            version=1,
        )
        session.add(jd_rec)
        session.flush()
        session.add(ParsedJdHeadRecord(
            job_version_id=job_ver_id, revision_id=jd_rec.id,
            confirmed_by=new_id(), confirmed_at=datetime.now(UTC), version=1,
        ))
        session.commit()

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_ver_id), "jobVersionId": str(job_ver_id)},
    )
    assert resp.status_code == 200
    summary = resp.json()["summary"]
    assert summary["uncertainSkills"] == ["Java"]
    assert "công nghệ liên quan" in summary["advice"]


def test_verify_jd_preview_access_rejects_unpublished_or_unavailable_core(monkeypatch):
    from urllib.error import HTTPError, URLError
    from fastapi import Request
    from app.matching.api import verify_jd_preview_access
    from app.shared.api import ApiContractError
    from app.shared.config import Settings

    class _StatusOpener:
        def __init__(self, exc):
            self.exc = exc

        def open(self, *_args, **_kwargs):
            raise self.exc

    fake_request = Request({"type": "http", "headers": [(b"authorization", b"Bearer token")], "state": {}})
    settings = Settings(db_url="sqlite://", auth_jwks_uri="http://auth/jwks", auth_jwt_issuer="iss", auth_jwt_audience="aud")

    monkeypatch.setattr("app.matching.api.build_opener", lambda *_args: _StatusOpener(
        HTTPError("http://core-service:8082", 404, "Not Found", {}, None)
    ))
    with pytest.raises(ApiContractError) as exc:
        verify_jd_preview_access(new_id(), fake_request, settings)
    assert exc.value.status_code == 404

    monkeypatch.setattr("app.matching.api.build_opener", lambda *_args: _StatusOpener(URLError("down")))
    with pytest.raises(ApiContractError) as exc2:
        verify_jd_preview_access(new_id(), fake_request, settings)
    assert exc2.value.status_code == 503


def test_matching_preview_rejects_tombstoned_cv_or_jd(test_setup):
    from app.shared.privacy import PrivacyTombstone
    client, _actor_id, cv_version_id, job_version_id, session_factory, _ = test_setup
    with session_factory() as session:
        session.add(PrivacyTombstone(kind="JD", resource_id=job_version_id, created_at=datetime.now(UTC)))
        session.commit()

    resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert resp.status_code == 410


def test_matching_preview_hybrid_mode_blends_85_15_and_falls_back_when_unavailable(test_setup, monkeypatch):
    from unittest.mock import Mock
    from app.matching.api import MatchingRuntimeConfig, get_matching_runtime_config
    from app.matching.semantic import HYBRID_VERSION

    client, _actor_id, cv_version_id, job_version_id, *_ = test_setup
    baseline_resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert baseline_resp.status_code == 200
    baseline_data = baseline_resp.json()
    assert baseline_data["algorithmVersion"] == "baseline-v7"
    baseline_score = baseline_data["finalScore"]

    client.app.dependency_overrides[get_matching_runtime_config] = lambda: MatchingRuntimeConfig(
        matching_mode="hybrid",
        semantic_cache_directory="unused-cache",
    )
    provider = Mock()
    provider.embed.return_value = [[1.0, 0.0], [1.0, 0.0]]
    monkeypatch.setattr("app.matching.semantic.local_provider", lambda _cache: provider)

    hybrid_resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert hybrid_resp.status_code == 200
    hybrid_data = hybrid_resp.json()
    assert hybrid_data["algorithmVersion"] == HYBRID_VERSION
    assert hybrid_data["finalScore"] == round(0.85 * baseline_score + 0.15 * 100.0, 2)
    semantic_components = [c for c in hybrid_data["explanation"]["components"] if c["name"] == "SEMANTIC_SIMILARITY"]
    assert len(semantic_components) == 1
    assert semantic_components[0]["details"]["baselineWeight"] == 85
    assert semantic_components[0]["details"]["semanticWeight"] == 15

    client.app.dependency_overrides[get_matching_runtime_config] = lambda: MatchingRuntimeConfig(
        matching_mode="hybrid",
        semantic_cache_directory=None,
    )
    fallback_resp = client.post(
        "/api/v2/matching-requests/preview",
        json={"cvVersionId": str(cv_version_id), "jobVersionId": str(job_version_id)},
    )
    assert fallback_resp.status_code == 200
    fallback_data = fallback_resp.json()
    assert fallback_data["algorithmVersion"] == "baseline-v7"
    assert fallback_data["finalScore"] == baseline_score
    assert all(c["name"] != "SEMANTIC_SIMILARITY" for c in fallback_data["explanation"]["components"])
