from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient
from identity_fixtures import new_id
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.shared.api import install_api_conventions
from app.shared.database import Base, get_session
from app.shared.security import AuthenticatedPrincipal, require_access_token
from app.task.api import router
from app.task.persistence import ProcessingTaskRecord


@pytest.fixture
def task_app():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    owner_id = new_id()
    other_id = new_id()
    owned_task_id = new_id()
    unowned_task_id = new_id()

    now = datetime.now(UTC)
    with session_factory() as session:
        session.add(ProcessingTaskRecord(
            id=owned_task_id,
            task_type="PARSE_CV",
            state="COMPLETED",
            attempt_count=1,
            processing_generation=1,
            resource_id=new_id(),
            owner_user_id=owner_id,
            submitted_at=now,
            updated_at=now,
        ))
        session.add(ProcessingTaskRecord(
            id=unowned_task_id,
            task_type="PARSE_JD",
            state="QUEUED",
            attempt_count=0,
            processing_generation=0,
            resource_id=new_id(),
            owner_user_id=None,
            submitted_at=now,
            updated_at=now,
        ))
        session.commit()

    app = FastAPI()
    install_api_conventions(app)
    app.include_router(router)

    def override_session():
        with session_factory() as session:
            yield session

    principal_holder = {"principal": AuthenticatedPrincipal(owner_id, ("CANDIDATE",))}
    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[require_access_token] = lambda: principal_holder["principal"]
    return TestClient(app), principal_holder, owner_id, other_id, owned_task_id, unowned_task_id


def test_get_task_enforces_owner_or_system_admin(task_app):
    client, principal_holder, owner_id, other_id, owned_task_id, unowned_task_id = task_app

    # Owner can view their own task
    assert client.get(f"/api/v2/ai-tasks/{owned_task_id}").status_code == 200

    # Different non-admin user gets 404 (no IDOR)
    principal_holder["principal"] = AuthenticatedPrincipal(other_id, ("CANDIDATE",))
    denied = client.get(f"/api/v2/ai-tasks/{owned_task_id}")
    assert denied.status_code == 404
    assert denied.json()["code"] == "AI_TASK_NOT_FOUND"

    # Non-admin cannot access task with owner_user_id=None
    assert client.get(f"/api/v2/ai-tasks/{unowned_task_id}").status_code == 404

    # SYSTEM_ADMIN can inspect both tasks
    principal_holder["principal"] = AuthenticatedPrincipal(other_id, ("SYSTEM_ADMIN",))
    assert client.get(f"/api/v2/ai-tasks/{owned_task_id}").status_code == 200
    assert client.get(f"/api/v2/ai-tasks/{unowned_task_id}").status_code == 200
