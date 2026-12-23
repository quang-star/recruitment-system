from datetime import UTC, datetime
from io import BytesIO
from urllib.error import HTTPError, URLError

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from identity_fixtures import new_id
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.cv.repository import ParsedCvHeadRecord, ParsedCvRevisionRecord
from app.jd.repository import ParsedJdHeadRecord, ParsedJdRevisionRecord
from app.matching.api import (
    JobRecommendationRequest,
    fetch_matchable_jobs,
    get_matchable_jobs_reader,
    router,
)
from app.matching.recommendations import RecommendationCandidate
from app.matching.shadow import register_job_domain
from app.shared.api import ApiContractError, install_api_conventions
from app.shared.config import Settings
from app.shared.database import Base, get_session
from app.shared.privacy import PrivacyTombstone
from app.shared.security import AuthenticatedPrincipal, require_access_token
from app.taxonomy.catalog import SkillCatalogRecord, seed_skills


def _add_confirmed_cv(
    session,
    *,
    owner_user_id: int,
    cv_version_id: int,
    skills: list[dict],
) -> ParsedCvRevisionRecord:
    rec = ParsedCvRevisionRecord(
        id=new_id(),
        cv_version_id=cv_version_id,
        owner_user_id=owner_user_id,
        revision_number=1,
        source_hash=f"sha256-cv-{cv_version_id}",
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        payload={
            "document": {"taxonomyVersion": "1.0.0"},
            "skills": skills,
            "evidence": [{"id": "e1", "page": 1, "start": 0, "end": 4}],
            "experiences": [
                {
                    "titleRaw": "Backend Developer",
                    "titleCanonical": "backend-developer",
                    "startMonth": "2022-01",
                    "endMonth": "2025-01",
                    "isCurrent": False,
                    "responsibilities": ["Build REST APIs with Java and Spring Boot"],
                    "skillIds": ["1", "2"],
                    "evidenceIds": ["e1"],
                    "confidence": 0.9,
                }
            ],
            "summary": {"totalExperienceMonths": 36, "overallConfidence": 0.9, "qualityFlags": []},
        },
        status="CONFIRMED",
        version=1,
    )
    session.add(rec)
    session.flush()
    session.add(
        ParsedCvHeadRecord(
            cv_version_id=cv_version_id,
            revision_id=rec.id,
            confirmed_by=owner_user_id,
            confirmed_at=datetime.now(UTC),
            version=1,
        )
    )
    return rec


def _add_jd(
    session,
    *,
    job_id: int,
    job_version_id: int,
    title: str,
    required_skills: list[dict],
    confirmed: bool = True,
) -> ParsedJdRevisionRecord:
    owner_id = new_id()
    rec = ParsedJdRevisionRecord(
        id=new_id(),
        job_id=job_id,
        job_version_id=job_version_id,
        owner_user_id=owner_id,
        revision_number=1,
        source_hash=f"sha256-jd-{job_version_id}",
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        payload={
            "document": {"jobVersionId": str(job_version_id), "taxonomyVersion": "1.0.0"},
            "title": {
                "raw": title,
                "canonicalFamily": "BACKEND",
                "level": "MIDDLE",
                "confidence": 0.9,
                "evidenceIds": [],
            },
            "requirements": {
                "requiredSkills": required_skills,
                "preferredSkills": [],
                "minimumRelevantExperienceMonths": 12,
                "education": [],
                "languages": [],
            },
            "responsibilities": [{"raw": "Build REST APIs with Java", "evidenceIds": []}],
            "overallConfidence": 0.9,
            "qualityFlags": [],
        },
        status="CONFIRMED" if confirmed else "PARSED",
        confirmed_by=owner_id if confirmed else None,
        version=1,
    )
    session.add(rec)
    session.flush()
    if confirmed:
        session.add(
            ParsedJdHeadRecord(
                job_version_id=job_version_id,
                revision_id=rec.id,
                confirmed_by=owner_id,
                confirmed_at=datetime.now(UTC),
                version=1,
            )
        )
    return rec


@pytest.fixture
def rec_setup():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    actor_id = new_id()
    cv_version_id = new_id()
    company_id = new_id()

    job_high = (new_id(), new_id())
    job_partial = (new_id(), new_id())
    job_degraded = (new_id(), new_id())
    job_tombstoned = (new_id(), new_id())
    job_outside_it = (new_id(), new_id())
    job_unconfirmed = (new_id(), new_id())

    with session_factory() as session:
        _add_confirmed_cv(
            session,
            owner_user_id=actor_id,
            cv_version_id=cv_version_id,
            skills=[
                {
                    "raw": "Java",
                    "canonicalSkillId": "1",
                    "normalizationStatus": "KNOWN",
                    "evidenceIds": ["e1"],
                    "confidence": 0.95,
                    "provenance": "EXTRACTED",
                },
                {
                    "raw": "Spring Boot",
                    "canonicalSkillId": "2",
                    "normalizationStatus": "KNOWN",
                    "evidenceIds": ["e1"],
                    "confidence": 0.95,
                    "provenance": "EXTRACTED",
                },
            ],
        )
        _add_jd(
            session,
            job_id=job_high[0],
            job_version_id=job_high[1],
            title="Java Spring Boot Engineer",
            required_skills=[
                {
                    "raw": "Java",
                    "canonicalSkillId": "1",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                },
                {
                    "raw": "Spring Boot",
                    "canonicalSkillId": "2",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                },
            ],
        )
        _add_jd(
            session,
            job_id=job_partial[0],
            job_version_id=job_partial[1],
            title="Java Kafka Engineer",
            required_skills=[
                {
                    "raw": "Java",
                    "canonicalSkillId": "1",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                },
                {
                    "raw": "Docker",
                    "canonicalSkillId": "3",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                },
            ],
        )
        _add_jd(
            session,
            job_id=job_degraded[0],
            job_version_id=job_degraded[1],
            title="No Required Skills IT Job",
            required_skills=[],
        )
        _add_jd(
            session,
            job_id=job_tombstoned[0],
            job_version_id=job_tombstoned[1],
            title="Erased JD",
            required_skills=[
                {
                    "raw": "Java",
                    "canonicalSkillId": "1",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                }
            ],
        )
        session.add(PrivacyTombstone(kind="JD", resource_id=job_tombstoned[1], created_at=datetime.now(UTC)))
        _add_jd(
            session,
            job_id=job_outside_it[0],
            job_version_id=job_outside_it[1],
            title="Accountant",
            required_skills=[
                {
                    "raw": "Java",
                    "canonicalSkillId": "1",
                    "normalizationStatus": "KNOWN",
                    "criticality": "CRITICAL",
                    "evidenceIds": [],
                    "confidence": 0.9,
                    "confirmedByRecruiter": True,
                }
            ],
        )
        register_job_domain(session, job_outside_it[1], "OUTSIDE_IT")
        _add_jd(
            session,
            job_id=job_unconfirmed[0],
            job_version_id=job_unconfirmed[1],
            title="Unconfirmed JD",
            required_skills=[],
            confirmed=False,
        )
        session.commit()

    candidates_holder = {
        "candidates": [
            RecommendationCandidate(job_id=job_partial[0], job_version_id=job_partial[1], company_id=company_id),
            RecommendationCandidate(job_id=job_high[0], job_version_id=job_high[1], company_id=company_id),
            RecommendationCandidate(job_id=job_degraded[0], job_version_id=job_degraded[1], company_id=company_id),
            RecommendationCandidate(job_id=job_tombstoned[0], job_version_id=job_tombstoned[1], company_id=company_id),
            RecommendationCandidate(job_id=job_outside_it[0], job_version_id=job_outside_it[1], company_id=company_id),
            RecommendationCandidate(job_id=job_unconfirmed[0], job_version_id=job_unconfirmed[1], company_id=company_id),
        ]
    }
    principal_holder = {"principal": AuthenticatedPrincipal(actor_id, ("CANDIDATE",))}

    app = FastAPI()
    install_api_conventions(app)
    app.include_router(router)

    def override_session():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[require_access_token] = lambda: principal_holder["principal"]
    app.dependency_overrides[get_matchable_jobs_reader] = lambda: (
        lambda _req, _http_req: candidates_holder["candidates"]
    )

    return {
        "client": TestClient(app),
        "actor_id": actor_id,
        "cv_version_id": cv_version_id,
        "company_id": company_id,
        "job_high": job_high,
        "job_partial": job_partial,
        "job_degraded": job_degraded,
        "session_factory": session_factory,
        "principal_holder": principal_holder,
        "candidates_holder": candidates_holder,
    }


def test_recommendations_ranks_it_jobs_and_excludes_erased_outside_it_and_degraded_by_default(rec_setup):
    client = rec_setup["client"]
    resp = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"])},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["cvVersionId"] == str(rec_setup["cv_version_id"])
    assert data["algorithmVersion"] == "baseline-v7"
    assert data["evaluatedJobsCount"] == 3  # high, partial, degraded (tombstoned/outside_it/unconfirmed excluded)
    assert data["totalMatchedCount"] == 2
    assert data["degradedCount"] == 1
    assert data["cvQualityFlags"] == []
    assert [item["jobId"] for item in data["items"]] == [
        str(rec_setup["job_high"][0]),
        str(rec_setup["job_partial"][0]),
    ]
    assert data["items"][0]["rank"] == 1
    assert data["items"][1]["rank"] == 2
    assert data["items"][0]["finalScore"] > data["items"][1]["finalScore"]
    assert data["items"][0]["summary"]["matchedRequiredSkills"] == 2
    assert data["items"][1]["summary"]["missingSkills"] == ["Docker"]
    assert data["items"][0]["explanation"]["inputRevisions"]["cv"] == data["cvRevisionId"]


def test_recommendations_include_degraded_only_when_requested_and_min_score_is_zero(rec_setup):
    client = rec_setup["client"]
    with_degraded = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"]), "includeDegraded": True},
    )
    assert with_degraded.status_code == 200
    body = with_degraded.json()
    assert [item["jobId"] for item in body["items"]] == [
        str(rec_setup["job_high"][0]),
        str(rec_setup["job_partial"][0]),
        str(rec_setup["job_degraded"][0]),
    ]
    assert body["items"][2]["status"] == "DEGRADED"
    assert "chỉ mang tính tham khảo" in body["items"][2]["summary"]["headline"]

    thresholded = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"]), "includeDegraded": True, "minScore": 60},
    )
    assert thresholded.status_code == 200
    assert [item["jobId"] for item in thresholded.json()["items"]] == [
        str(rec_setup["job_high"][0]),
    ]


def test_recommendations_applies_limit_and_reports_cv_skills_unavailable(rec_setup):
    client = rec_setup["client"]
    limited = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"]), "limit": 1},
    )
    assert limited.status_code == 200
    assert limited.json()["totalMatchedCount"] == 2
    assert len(limited.json()["items"]) == 1
    second = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"]), "limit": 1, "offset": 1},
    ).json()
    assert second["totalMatchedCount"] == 2
    assert second["items"][0]["rank"] == 2
    assert second["items"][0]["jobId"] != limited.json()["items"][0]["jobId"]

    no_skill_cv_id = new_id()
    with rec_setup["session_factory"]() as session:
        _add_confirmed_cv(session, owner_user_id=rec_setup["actor_id"], cv_version_id=no_skill_cv_id, skills=[])
        session.commit()

    resp = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(no_skill_cv_id)},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["cvQualityFlags"] == ["CV_SKILLS_UNAVAILABLE"]
    assert body["totalMatchedCount"] == 0
    assert body["degradedCount"] == 3


def test_recommendations_guards_role_ownership_confirmation_and_erasure(rec_setup):
    client = rec_setup["client"]

    rec_setup["principal_holder"]["principal"] = AuthenticatedPrincipal(new_id(), ("RECRUITER",))
    forbidden = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"])},
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["code"] == "FORBIDDEN"

    rec_setup["principal_holder"]["principal"] = AuthenticatedPrincipal(rec_setup["actor_id"], ("CANDIDATE",))
    not_found = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(new_id())},
    )
    assert not_found.status_code == 404
    assert not_found.json()["code"] == "CV_NOT_FOUND"

    unconfirmed_cv = new_id()
    with rec_setup["session_factory"]() as session:
        session.add(
            ParsedCvRevisionRecord(
                id=new_id(),
                cv_version_id=unconfirmed_cv,
                owner_user_id=rec_setup["actor_id"],
                revision_number=1,
                source_hash="sha-unconfirmed",
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
                payload={"skills": [], "experiences": [], "summary": {"totalExperienceMonths": 0}},
                status="PARSED",
                version=1,
            )
        )
        session.commit()
    not_confirmed = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(unconfirmed_cv)},
    )
    assert not_confirmed.status_code == 409
    assert not_confirmed.json()["code"] == "CV_NOT_CONFIRMED"

    with rec_setup["session_factory"]() as session:
        session.add(PrivacyTombstone(kind="CV", resource_id=rec_setup["cv_version_id"], created_at=datetime.now(UTC)))
        session.commit()
    erased = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"])},
    )
    assert erased.status_code == 410
    assert erased.json()["code"] == "CV_DELETED"


def test_recommendations_validates_request_bounds_and_uses_published_taxonomy_version(rec_setup):
    client = rec_setup["client"]
    with rec_setup["session_factory"]() as session:
        session.add(SkillCatalogRecord(id=1, version=3, published_version=4, skills=seed_skills()))
        session.commit()

    valid = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(rec_setup["cv_version_id"])},
    )
    assert valid.status_code == 200
    assert valid.json()["taxonomyVersion"] == "1.0.4"

    for bad_payload in (
        {"cvVersionId": str(rec_setup["cv_version_id"]), "limit": 0},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "limit": 51},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "offset": -1},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "offset": 501},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "minScore": 101},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "minSalary": 3000, "maxSalary": 1000},
        {"cvVersionId": str(rec_setup["cv_version_id"]), "unexpectedField": True},
    ):
        resp = client.post("/api/v2/matching-requests/recommendations", json=bad_payload)
        assert resp.status_code in (400, 422)


def test_fetch_matchable_jobs_encodes_filters_propagates_correlation_and_handles_failures(monkeypatch):
    captured = {}

    class _FakeResponse:
        status = 200

        def __init__(self, body: bytes):
            self._buf = BytesIO(body)

        def read(self, amt: int = -1) -> bytes:
            return self._buf.read(amt)

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

    class _RecordingOpener:
        def __init__(self, body: bytes):
            self.body = body

        def open(self, req, timeout=None):
            captured["url"] = req.full_url
            captured["headers"] = dict(req.header_items())
            captured["timeout"] = timeout
            return _FakeResponse(self.body)

    settings = Settings(
        db_url="sqlite://",
        auth_jwks_uri="http://auth/jwks",
        auth_jwt_issuer="iss",
        auth_jwt_audience="aud",
        matching_core_jobs_url="http://core-service:8082/api/v2/public/jobs/matchable",
    )
    fake_request = Request(
        {"type": "http", "headers": [], "state": {"correlation_id": "779494ac-c858-4570-a884-6e88423b8e2b"}}
    )
    req_model = JobRecommendationRequest(
        cvVersionId="10",
        location="Hà Nội",
        workMode="REMOTE",
        minSalary=15000000,
    )

    monkeypatch.setattr(
        "app.matching.api.build_opener",
        lambda *_args: _RecordingOpener(
            b'[{"jobId":"101","jobVersionId":"202","companyId":"303"},'
            b'{"jobId":"101","jobVersionId":"202","companyId":"303"}]'
        ),
    )
    items = fetch_matchable_jobs(req_model, fake_request, settings)
    assert items == [RecommendationCandidate(job_id=101, job_version_id=202, company_id=303)]
    assert "workMode=REMOTE" in captured["url"]
    assert "minSalary=15000000" in captured["url"]
    assert "limit=500" in captured["url"]
    assert captured["headers"].get("X-correlation-id") == "779494ac-c858-4570-a884-6e88423b8e2b"

    bad_url_settings = Settings(
        db_url="sqlite://",
        auth_jwks_uri="http://auth/jwks",
        auth_jwt_issuer="iss",
        auth_jwt_audience="aud",
        matching_core_jobs_url="http://core-service:8082/api/v2/other",
    )
    with pytest.raises(ApiContractError) as bad_url_exc:
        fetch_matchable_jobs(req_model, fake_request, bad_url_settings)
    assert bad_url_exc.value.status_code == 503
    assert bad_url_exc.value.code == "CORE_JOB_POOL_UNAVAILABLE"

    monkeypatch.setattr(
        "app.matching.api.build_opener",
        lambda *_args: _RecordingOpener(b"x" * 262145),
    )
    with pytest.raises(ApiContractError) as oversized_exc:
        fetch_matchable_jobs(req_model, fake_request, settings)
    assert oversized_exc.value.status_code == 503

    class _ErrorOpener:
        def __init__(self, exc):
            self.exc = exc

        def open(self, *_args, **_kwargs):
            raise self.exc

    monkeypatch.setattr(
        "app.matching.api.build_opener",
        lambda *_args: _ErrorOpener(HTTPError("http://core-service:8082", 500, "Err", {}, None)),
    )
    with pytest.raises(ApiContractError) as http_exc:
        fetch_matchable_jobs(req_model, fake_request, settings)
    assert http_exc.value.status_code == 503

    monkeypatch.setattr("app.matching.api.build_opener", lambda *_args: _ErrorOpener(URLError("down")))
    with pytest.raises(ApiContractError) as net_exc:
        fetch_matchable_jobs(req_model, fake_request, settings)
    assert net_exc.value.status_code == 503


def test_recommendations_hybrid_mode_batches_embeddings_keeps_degraded_and_falls_back(rec_setup, monkeypatch):
    from unittest.mock import Mock
    from app.matching.api import MatchingRuntimeConfig, get_matching_runtime_config
    from app.matching.semantic import HYBRID_VERSION

    client = rec_setup["client"]
    cv_version_id = rec_setup["cv_version_id"]

    base_resp = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(cv_version_id), "includeDegraded": True},
    )
    assert base_resp.status_code == 200
    base_data = base_resp.json()
    base_by_job = {item["jobId"]: item["finalScore"] for item in base_data["items"]}
    assert base_data["algorithmVersion"] == "baseline-v7"

    client.app.dependency_overrides[get_matching_runtime_config] = lambda: MatchingRuntimeConfig(
        matching_mode="hybrid",
        semantic_cache_directory="unused-cache",
    )
    provider = Mock()
    # 1 CV + 2 COMPLETED JDs (job_partial and job_high); DEGRADED job must not be embedded/blended
    provider.embed.return_value = [[1.0, 0.0], [0.0, 1.0], [1.0, 0.0]]
    monkeypatch.setattr("app.matching.semantic.local_provider", lambda _cache: provider)

    hybrid_resp = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(cv_version_id), "includeDegraded": True},
    )
    assert hybrid_resp.status_code == 200
    hybrid_data = hybrid_resp.json()
    provider.embed.assert_called_once()
    assert len(provider.embed.call_args.args[0]) == 3
    assert hybrid_data["algorithmVersion"] == HYBRID_VERSION

    hybrid_by_job = {item["jobId"]: item for item in hybrid_data["items"]}
    high_id = str(rec_setup["job_high"][0])
    partial_id = str(rec_setup["job_partial"][0])
    degraded_id = str(rec_setup["job_degraded"][0])

    assert hybrid_by_job[high_id]["algorithmVersion"] == HYBRID_VERSION
    assert hybrid_by_job[high_id]["finalScore"] == round(0.85 * base_by_job[high_id] + 0.15 * 100.0, 2)
    assert hybrid_by_job[partial_id]["algorithmVersion"] == HYBRID_VERSION
    assert hybrid_by_job[partial_id]["finalScore"] == round(0.85 * base_by_job[partial_id] + 0.15 * 0.0, 2)
    assert hybrid_by_job[degraded_id]["algorithmVersion"] == "baseline-v7"
    assert hybrid_by_job[degraded_id]["finalScore"] == base_by_job[degraded_id]

    client.app.dependency_overrides[get_matching_runtime_config] = lambda: MatchingRuntimeConfig(
        matching_mode="hybrid",
        semantic_cache_directory=None,
    )
    fallback_resp = client.post(
        "/api/v2/matching-requests/recommendations",
        json={"cvVersionId": str(cv_version_id), "includeDegraded": True},
    )
    assert fallback_resp.status_code == 200
    fallback_data = fallback_resp.json()
    assert fallback_data["algorithmVersion"] == "baseline-v7"
    assert {item["jobId"]: item["finalScore"] for item in fallback_data["items"]} == base_by_job
