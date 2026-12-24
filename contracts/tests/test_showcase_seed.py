"""Offline regression tests for the Coolify-ready showcase dataset and seeder."""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
import importlib.util
from pathlib import Path
import re
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("showcase_seed", ROOT / "scripts/seed-showcase.py")
assert SPEC and SPEC.loader
showcase = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(showcase)
FIXTURE = ROOT / "scripts/seed-showcase-data.json"


class FakeShowcaseApi:
    def __init__(self) -> None:
        self.counter = 9007199254740993
        self.catalog = [
            {"id": "1", "kind": "INDUSTRY", "parentId": None, "name": "Công nghệ thông tin", "status": "ACTIVE", "version": 0},
            {"id": "2", "kind": "SPECIALIZATION", "parentId": "1", "name": "Phát triển phần mềm", "status": "ACTIVE", "version": 0},
            {"id": "3", "kind": "SPECIALIZATION", "parentId": "1", "name": "Dữ liệu & AI", "status": "ACTIVE", "version": 0},
            {"id": "4", "kind": "SPECIALIZATION", "parentId": "1", "name": "An toàn thông tin", "status": "ACTIVE", "version": 0},
            {"id": "5", "kind": "SPECIALIZATION", "parentId": "1", "name": "Hạ tầng & mạng", "status": "ACTIVE", "version": 0},
            {"id": "6", "kind": "POSITION", "parentId": "2", "name": "Backend Developer", "status": "ACTIVE", "version": 0},
        ]
        self.skill_version = 0
        self.skills = [
            {"stableId": "1", "canonicalName": "Java", "normalizedName": "java", "type": "language", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "2", "canonicalName": "Spring Boot", "normalizedName": "spring-boot", "type": "framework", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "3", "canonicalName": "React", "normalizedName": "react", "type": "framework", "category": "frontend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "4", "canonicalName": "Next.js", "normalizedName": "next.js", "type": "framework", "category": "frontend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "5", "canonicalName": "Python", "normalizedName": "python", "type": "language", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "6", "canonicalName": "FastAPI", "normalizedName": "fastapi", "type": "framework", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "7", "canonicalName": "Docker", "normalizedName": "docker", "type": "devops", "category": "devops", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "8", "canonicalName": "Kubernetes", "normalizedName": "kubernetes", "type": "devops", "category": "devops", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "9", "canonicalName": "PostgreSQL", "normalizedName": "postgresql", "type": "database", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "10", "canonicalName": "MySQL", "normalizedName": "mysql", "type": "database", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "11", "canonicalName": "Apache Kafka", "normalizedName": "apache-kafka", "type": "other", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "12", "canonicalName": "Redis", "normalizedName": "redis", "type": "database", "category": "backend", "aliases": [], "relations": [], "status": "ACTIVE"},
            {"stableId": "101", "canonicalName": "LangChain", "normalizedName": "langchain", "type": "library", "category": "data_ai", "aliases": [], "relations": [], "status": "PENDING"},
            {"stableId": "102", "canonicalName": "OpenTelemetry", "normalizedName": "opentelemetry", "type": "other", "category": "devops", "aliases": [], "relations": [], "status": "PENDING"},
            {"stableId": "103", "canonicalName": "GraphQL Mesh", "normalizedName": "graphql-mesh", "type": "other", "category": "backend", "aliases": [], "relations": [], "status": "PENDING"},
            {"stableId": "104", "canonicalName": "Team Collaboration", "normalizedName": "team-collaboration", "type": "soft_skill", "category": "cross_functional", "aliases": [], "relations": [], "status": "PENDING"},
        ]
        self.companies: list[dict] = []
        self.members: dict[str, list[dict]] = {}
        self.invitations: dict[str, list[dict]] = {}
        self.mailpit_messages: list[dict] = []
        self.jobs: dict[str, list[dict]] = {}
        self.parsed_jds: dict[str, dict] = {}
        self.candidate_profiles: dict[str, dict] = {}
        self.cvs: dict[str, list[dict]] = {}
        self.parsed_cvs: dict[str, dict] = {}
        self.drafts: dict[str, list[dict]] = {}
        self.applications: list[dict] = []
        self.notifications: dict[str, list[dict]] = {}
        self.uploaded_cv_bytes: dict[str, bytes] = {}
        self.accounts: dict[str, str] = {
            "quantri@smart.local": "admin-token",
            "tuyendung@smart.local": "recruiter-token",
            "nguyenquangit1612@gmail.com": "cand-0",
        }
        self.recruiter_profiles: dict[str, dict] = {}
        self.pending_verifications: dict[str, str] = {}

    def next_id(self) -> str:
        self.counter += 1
        return str(self.counter)

    def multipart_file(
        self,
        path: str,
        filename: str,
        content: bytes,
        content_type: str,
        token: str,
        *,
        extra_fields: dict[str, str] | None = None,
    ) -> dict:
        if path.startswith("/api/v2/candidates/me/avatar"):
            assert content_type == "image/png"
            assert content.startswith(b"\x89PNG\r\n\x1a\n")
            prof = self.candidate_profiles[token]
            prof["avatarUrl"] = f"/api/v2/candidates/me/avatar/{self.next_id()}"
            prof["version"] += 1
            return deepcopy(prof)
        return self.multipart_pdf(path, (extra_fields or {}).get("title", filename), filename, content, token)

    def multipart_pdf(self, path: str, title: str, filename: str, content: bytes, token: str) -> dict:
        assert path == "/api/v2/cvs"
        assert content.startswith(b"%PDF-")
        assert filename.endswith(".pdf")
        cv_id = self.next_id()
        ver_id = self.next_id()
        rev_id = self.next_id()
        item = {
            "cvId": cv_id,
            "title": title,
            "activeVersion": {"cvVersionId": ver_id, "processingStatus": "PARSED"},
        }
        self.cvs.setdefault(token, []).append(item)
        self.uploaded_cv_bytes[title] = content
        self.parsed_cvs[ver_id] = {
            "revisionId": rev_id,
            "status": "PARSED",
            "cvId": cv_id,
            "token": token,
            "payload": {
                "skills": [
                    {"raw": "Java"},
                    {"raw": "Spring Boot"},
                    {"raw": "PostgreSQL"},
                    {"raw": "Docker"},
                ],
                "experiences": [{"titleRaw": "Backend Developer", "titleCanonical": "BACKEND_DEVELOPER"}],
                "education": [{"degreeLevel": "BACHELOR", "fieldOfStudy": "Computer Science"}],
            },
        }
        return deepcopy(item)

    def json(self, method: str, path: str, *, payload=None, token: str | None = None, headers=None, mailpit: bool = False):
        if mailpit:
            if path == "/api/v1/messages":
                return {"messages": deepcopy(self.mailpit_messages)}
            if path.startswith("/api/v1/search?query="):
                email = path.split("query=", 1)[1].split("&", 1)[0]
                return {"messages": [m for m in self.mailpit_messages if any(t.get("Address") == email for t in m.get("To", []))]}
            if path.startswith("/api/v1/message/"):
                msg_id = path.rsplit("/", 1)[-1]
                msg = next(m for m in self.mailpit_messages if m["ID"] == msg_id)
                return deepcopy(msg)
            raise AssertionError(f"Unexpected Mailpit call: {method} {path}")
        assert path.startswith("/api/v2/")

        if path == "/api/v2/auth/register":
            assert method == "POST"
            email = payload["email"].casefold()
            tok = self.accounts.setdefault(email, f"cand-{email}")
            vtok = f"{int(self.next_id()):064x}"
            self.pending_verifications[email] = vtok
            self.mailpit_messages.append({
                "ID": str(len(self.mailpit_messages) + 1),
                "Subject": "Verify email",
                "To": [{"Address": email}],
                "Snippet": f"https://localhost:5173/verify-email?token={vtok}",
            })
            return {"status": "PENDING"}

        if path == "/api/v2/auth/verify-email":
            assert method == "POST"
            return {"verified": True}

        if path == "/api/v2/auth/login":
            assert method == "POST"
            email = payload["email"].casefold()
            if email not in self.accounts:
                raise showcase.ApiFailure(401, {"message": "Invalid credentials"}, method, path)
            tok = self.accounts[email]
            roles = ["SYSTEM_ADMIN"] if tok == "admin-token" else (["RECRUITER"] if tok == "recruiter-token" else ["CANDIDATE"])
            return {"accessToken": tok, "roles": roles}

        if path == "/api/v2/recruiter/profile":
            if method == "GET":
                if token not in self.recruiter_profiles:
                    raise showcase.ApiFailure(404, {"message": "Not found"}, method, path)
                return deepcopy(self.recruiter_profiles[token])
            assert method == "PUT"
            self.recruiter_profiles[token] = {**payload, "version": 0}
            return deepcopy(self.recruiter_profiles[token])

        if path.startswith("/api/v2/recruiter/applications?") and method == "GET":
            assert token == "recruiter-token"
            match_jid = re.search(r"jobId=(\d+)", path)
            jid = match_jid.group(1) if match_jid else None
            filtered = [a for a in self.applications if jid is None or str(a["jobId"]) == jid]
            return {"items": deepcopy(filtered[:1]), "total": len(filtered), "page": 0, "size": 1}

        if path == "/api/v2/dashboard/catalog":
            assert token == "admin-token"
            if method == "GET":
                return deepcopy(self.catalog)
            assert method == "POST"
            assert payload["parentId"] is None or isinstance(payload["parentId"], str)
            entry = {
                "id": self.next_id(),
                "kind": payload["kind"],
                "parentId": payload["parentId"],
                "name": payload["name"],
                "status": "ACTIVE",
                "version": 0,
            }
            self.catalog.append(entry)
            return deepcopy(entry)

        match = re.fullmatch(r"/api/v2/dashboard/catalog/(\d+)", path)
        if match:
            assert token == "admin-token" and method == "PUT"
            entry = next(c for c in self.catalog if c["id"] == match.group(1))
            assert payload["version"] == entry["version"]
            action = payload["action"]
            if action == "APPROVE":
                entry["status"] = "ACTIVE"
            elif action == "DEFER":
                entry["status"] = "DEFERRED"
            elif action == "REJECT":
                entry["status"] = "REJECTED"
            elif action == "MERGE":
                entry["status"] = "MERGED"
                entry["mergedIntoId"] = payload["mergeTargetId"]
            entry["version"] += 1
            return deepcopy(entry)

        if path == "/api/v2/taxonomy/skills":
            assert token == "admin-token"
            if method == "GET":
                return {"version": self.skill_version, "taxonomyVersion": f"1.0.{self.skill_version}", "skills": deepcopy(self.skills)}
            assert method == "POST" and payload["version"] == self.skill_version
            self.skill_version += 1
            action = payload["action"]
            if action == "CREATE":
                entry = {
                    "stableId": self.next_id(),
                    "canonicalName": payload["name"],
                    "normalizedName": payload["name"].casefold(),
                    "type": payload["type"],
                    "category": payload["category"],
                    "aliases": [{"value": a} for a in payload.get("aliases", [])],
                    "relations": [],
                    "status": "ACTIVE",
                }
                self.skills.append(entry)
                return {"version": self.skill_version, "taxonomyVersion": f"1.0.{self.skill_version}", "skill": deepcopy(entry)}
            entry = next(s for s in self.skills if s["stableId"] == payload["skillId"])
            if action == "EDIT":
                entry["canonicalName"] = payload["name"]
                entry["aliases"] = [{"value": a} for a in payload.get("aliases", [])]
                entry["type"] = payload["type"]
                entry["category"] = payload["category"]
                entry["relations"] = deepcopy(payload.get("relations", []))
            elif action == "DEFER":
                entry["status"] = "DEFERRED"
            elif action == "REJECT":
                entry["status"] = "REJECTED"
            return {"version": self.skill_version, "taxonomyVersion": f"1.0.{self.skill_version}", "skill": deepcopy(entry)}

        if path.startswith("/api/v2/taxonomy/pending-skills"):
            assert token == "admin-token" and method == "GET"
            pending = [
                {"skillId": s["stableId"], "name": s["canonicalName"], "status": s["status"], "occurrenceCount": idx + 1}
                for idx, s in enumerate(self.skills)
                if s["status"] == "PENDING"
            ]
            return {"items": pending, "totalElements": len(pending)}

        if path == "/api/v2/companies":
            if method == "GET":
                if token == "recruiter-token":
                    return deepcopy(self.companies)
                return deepcopy([
                    c for c in self.companies
                    if any(m["token"] == token and m["status"] == "ACTIVE" for m in self.members.get(c["companyId"], []))
                ])
            assert token == "recruiter-token" and method == "POST"
            cid = self.next_id()
            item = {**payload, "companyId": cid, "status": "PENDING", "version": 0}
            self.companies.append(item)
            self.members[cid] = [{"memberId": self.next_id(), "companyId": cid, "userId": "2", "role": "OWNER", "status": "ACTIVE", "version": 0, "token": token}]
            self.invitations[cid] = []
            return deepcopy(item)

        match = re.fullmatch(r"/api/v2/companies/(\d+)/members", path)
        if match:
            assert method == "GET"
            return deepcopy([{k: v for k, v in m.items() if k != "token"} for m in self.members[match.group(1)]])

        match = re.fullmatch(r"/api/v2/companies/(\d+)/members/(\d+)", path)
        if match:
            assert method == "PATCH"
            member = next(m for m in self.members[match.group(1)] if m["memberId"] == match.group(2))
            assert payload["version"] == member["version"]
            member["role"] = payload["role"]
            member["status"] = payload["status"]
            member["version"] += 1
            return deepcopy({k: v for k, v in member.items() if k != "token"})

        match = re.fullmatch(r"/api/v2/companies/(\d+)/invitations", path)
        if match:
            cid = match.group(1)
            if method == "GET":
                return deepcopy([{k: v for k, v in i.items() if k != "_token"} for i in self.invitations[cid]])
            assert method == "POST"
            raw_tok = f"{int(self.next_id()):064x}"
            inv = {
                "invitationId": self.next_id(),
                "companyId": cid,
                "email": payload["email"],
                "role": payload["role"],
                "acceptedByUserId": None,
                "acceptedAt": None,
                "revokedAt": None,
                "version": 0,
                "_token": raw_tok,
            }
            self.invitations[cid].append(inv)
            self.mailpit_messages.append({
                "ID": str(len(self.mailpit_messages) + 1),
                "Subject": "Company invitation",
                "To": [{"Address": payload["email"]}],
                "Snippet": f"https://localhost:5173/accept-invitation?token={raw_tok}",
            })
            return deepcopy({k: v for k, v in inv.items() if k != "_token"})

        if path in {"/api/v2/companies/invitations/accept", "/api/v2/auth/company-invitations/accept"}:
            assert method == "POST"
            tok = payload["token"]
            for cid, invs in self.invitations.items():
                for inv in invs:
                    if inv["_token"] == tok:
                        uid = self.next_id()
                        inv["acceptedByUserId"] = uid
                        inv["acceptedAt"] = "2026-12-21T00:00:00Z"
                        member = {
                            "memberId": self.next_id(),
                            "companyId": cid,
                            "userId": uid,
                            "role": inv["role"],
                            "status": "ACTIVE",
                            "version": 0,
                            "token": token,
                        }
                        self.members[cid].append(member)
                        return deepcopy({k: v for k, v in member.items() if k != "token"})
            raise AssertionError("Unknown invitation token")

        if path.startswith("/api/v2/dashboard/companies?"):
            assert token == "admin-token" and method == "GET"
            return {"items": deepcopy([c for c in self.companies if c["status"] == "CLOSED"])}

        match = re.fullmatch(r"/api/v2/dashboard/companies/(\d+)/(approve|suspend|reject)", path)
        if match:
            assert token == "admin-token" and method == "POST"
            comp = next(c for c in self.companies if c["companyId"] == match.group(1))
            assert payload["version"] == comp["version"]
            action = match.group(2)
            comp["status"] = {"approve": "ACTIVE", "suspend": "SUSPENDED", "reject": "CLOSED"}[action]
            comp["version"] += 1
            return deepcopy(comp)

        match = re.fullmatch(r"/api/v2/companies/(\d+)/jobs", path)
        if match:
            assert token == "recruiter-token"
            items = self.jobs.setdefault(match.group(1), [])
            if method == "GET":
                return deepcopy(items)
            assert method == "POST"
            cat = payload["category"]
            for id_field in ("industryId", "specializationId", "positionId"):
                if id_field in cat and cat[id_field] is not None:
                    assert isinstance(cat[id_field], str)
            if cat.get("positionId") is None and cat.get("positionName"):
                if not any(c["kind"] == "POSITION" and c["parentId"] == cat.get("specializationId") and c["name"] == cat["positionName"] for c in self.catalog):
                    self.catalog.append({
                        "id": self.next_id(),
                        "kind": "POSITION",
                        "parentId": cat.get("specializationId"),
                        "name": cat["positionName"],
                        "status": "PENDING",
                        "version": 0,
                    })
            is_it = cat.get("industryId") == "1"
            job = {
                **payload,
                "jobId": self.next_id(),
                "jobVersionId": self.next_id(),
                "status": "DRAFT",
                "matchingSupported": is_it,
                "version": 0,
            }
            items.append(job)
            if is_it:
                self.parsed_jds[job["jobVersionId"]] = {"revisionId": self.next_id(), "status": "PARSED"}
            return deepcopy(job)

        match = re.fullmatch(r"/api/v2/parsed-jds/(\d+)(/confirm)?", path)
        if match:
            rev = self.parsed_jds[match.group(1)]
            if match.group(2):
                assert method == "POST" and payload == {"expectedRevisionId": rev["revisionId"]}
                rev["status"] = "CONFIRMED"
            return deepcopy(rev)

        match = re.fullmatch(r"/api/v2/jobs/(\d+)(?:/(publish|close)\?version=(\d+))?", path)
        if match:
            job = next(j for group in self.jobs.values() for j in group if j["jobId"] == match.group(1))
            if match.group(2) == "publish":
                comp_id = next(cid for cid, group in self.jobs.items() if any(j["jobId"] == job["jobId"] for j in group))
                comp = next(c for c in self.companies if c["companyId"] == comp_id)
                assert comp["status"] == "ACTIVE"
                if job["matchingSupported"]:
                    assert self.parsed_jds[job["jobVersionId"]]["status"] == "CONFIRMED"
                job["status"] = "PUBLISHED"
                job["version"] += 1
            elif match.group(2) == "close":
                assert job["status"] == "PUBLISHED"
                job["status"] = "CLOSED"
                job["version"] += 1
            return deepcopy(job)

        if path == "/api/v2/candidates/me":
            if method == "GET":
                if token not in self.candidate_profiles:
                    raise showcase.ApiFailure(404, {"message": "Not found"}, "GET", path)
                return deepcopy(self.candidate_profiles[token])
            assert method == "PUT"
            prof = {**payload, "candidateProfileId": self.next_id(), "version": (payload.get("version") or 0) + 1}
            self.candidate_profiles[token] = prof
            return deepcopy(prof)

        if path == "/api/v2/cvs":
            assert method == "GET"
            return deepcopy(self.cvs.get(token, []))

        match = re.fullmatch(r"/api/v2/cvs/(\d+)", path)
        if match:
            cv = next(c for items in self.cvs.values() for c in items if c["cvId"] == match.group(1))
            return deepcopy(cv)

        match = re.fullmatch(r"/api/v2/parsed-cvs/(\d+)(/confirm)?", path)
        if match:
            rev = self.parsed_cvs[match.group(1)]
            if match.group(2):
                assert method == "POST" and payload == {"expectedRevisionId": rev["revisionId"]}
                rev["status"] = "CONFIRMED"
                cv = next(c for c in self.cvs[rev["token"]] if c["cvId"] == rev["cvId"])
                cv["activeVersion"]["processingStatus"] = "CONFIRMED"
            return deepcopy(rev)

        if path == "/api/v2/cvs/drafts":
            items = self.drafts.setdefault(token, [])
            if method == "GET":
                return deepcopy(items)
            assert method == "POST"
            draft = {**payload, "draftId": self.next_id(), "version": 0}
            items.append(draft)
            return deepcopy(draft)

        if path == "/api/v2/candidate/applications":
            if method == "GET":
                return deepcopy([a for a in self.applications if a["_owner"] == token])
            assert method == "POST" and headers and headers.get("Idempotency-Key")
            app = {
                "applicationId": self.next_id(),
                "jobId": payload["jobId"],
                "status": "SUBMITTED",
                "version": 0,
                "_owner": token,
            }
            self.applications.append(app)
            return deepcopy(app)

        match = re.fullmatch(r"/api/v2/candidate/applications/(\d+)/withdraw", path)
        if match:
            assert method == "POST"
            app = next(a for a in self.applications if a["applicationId"] == match.group(1))
            assert app["_owner"] == token and payload["version"] == app["version"]
            app["status"] = "WITHDRAWN"
            app["version"] += 1
            return deepcopy(app)

        match = re.fullmatch(r"/api/v2/applications/(\d+)/match", path)
        if match:
            app = next((a for a in self.applications if a["applicationId"] == match.group(1)), None)
            if app and app["status"] == "WITHDRAWN":
                raise showcase.ApiFailure(404, {"message": "CV access revoked"}, "GET", path)
            return {"status": "COMPLETED", "finalScore": 84.5, "algorithmVersion": "baseline-v7", "taxonomyVersion": "1.0.42"}

        match = re.fullmatch(r"/api/v2/recruiter/applications/(\d+)/status", path)
        if match:
            assert token == "recruiter-token" and method == "PATCH"
            app = next(a for a in self.applications if a["applicationId"] == match.group(1))
            assert payload["version"] == app["version"]
            app["status"] = payload["status"]
            app["version"] += 1
            return deepcopy(app)

        if path.startswith("/api/v2/notifications"):
            if method == "GET":
                items = self.notifications.setdefault(
                    token,
                    [{"notificationId": self.next_id(), "version": 0, "readAt": None} for _ in range(4)],
                )
                unread = sum(1 for i in items if i["readAt"] is None)
                return {"items": deepcopy(items), "totalCount": len(items), "unreadCount": unread}
            match = re.fullmatch(r"/api/v2/notifications/(\d+)/read\?version=(\d+)", path)
            if match and method == "PATCH":
                item = next(i for i in self.notifications[token] if i["notificationId"] == match.group(1))
                item["readAt"] = "2026-12-21T00:00:00Z"
                item["version"] += 1
                return None

        raise AssertionError(f"Unexpected API call: {method} {path}")


def _allowed_provinces() -> set[str]:
    source = (ROOT / "web/src/shared/constants/provinces.ts").read_text(encoding="utf-8")
    match = re.search(r"export const VIETNAM_PROVINCES = \[(.*?)\] as const;", source, re.DOTALL)
    assert match
    provinces = set(re.findall(r'"([^"]+)"', match.group(1)))
    provinces.add("Bình Dương")
    return provinces


def test_showcase_fixture_has_realistic_content_assets_and_no_demo_clutter():
    from jsonschema import Draft202012Validator

    assert "demo" not in FIXTURE.read_text(encoding="utf-8").lower()
    fixture = showcase.load_showcase_fixture(FIXTURE)
    assert len(fixture["companies"]) == 41
    statuses = [g.get("targetStatus", "ACTIVE" if g["approve"] else "PENDING") for g in fixture["companies"]]
    assert statuses.count("ACTIVE") == 35
    assert statuses.count("PENDING") == 3
    assert statuses.count("SUSPENDED") == 2
    assert statuses.count("CLOSED") == 1
    total_jobs = sum(len(g["jobs"]) for g in fixture["companies"])
    assert total_jobs == 165
    assert len(fixture["catalog"]["extraSkills"]) == 60
    assert len(fixture["catalog"]["skillRelations"]) == 16
    assert len(fixture["catalog"]["nonItIndustries"]) == 9
    assert len(fixture["candidates"]) == 57
    assert sum(len(candidate["cvs"]) for candidate in fixture["candidates"]) == 67
    assert sum(len(candidate.get("drafts", [])) for candidate in fixture["candidates"]) == 16
    assert sum(len(candidate.get("applications", [])) for candidate in fixture["candidates"]) == 278

    allowed_provinces = _allowed_provinces()
    banned = ("(demo)", "tin demo", "dữ liệu demo", "chưa được thu thập")
    public_dir = ROOT / "web/public"
    all_jobs: list[dict] = []
    published_active_jobs: set[tuple[str, int]] = set()
    active_slugs: set[str] = set()
    it_intern_jobs: list[dict] = []
    for group in fixture["companies"]:
        comp = group["company"]
        is_active = (group.get("targetStatus") or ("ACTIVE" if group["approve"] else "PENDING")) == "ACTIVE"
        if is_active:
            active_slugs.add(comp["slug"])
            website = comp["websiteUrl"].casefold()
            assert "example." not in website and "smart.local" not in website
        for asset_field in ("logoUrl", "coverImageUrl"):
            asset_url = comp.get(asset_field)
            if asset_url and asset_url.startswith("/"):
                assert (public_dir / asset_url.lstrip("/")).is_file(), f"Missing asset {asset_url}"
        for field in ("legalName", "displayName", "description"):
            assert not any(b in comp[field].casefold() for b in banned)
        for idx, job in enumerate(group["jobs"]):
            all_jobs.append(job)
            if is_active and job.get("targetJobStatus", "PUBLISHED") == "PUBLISHED":
                published_active_jobs.add((comp["slug"], idx))
            if (
                job["categoryRef"]["industry"] == "Công nghệ thông tin"
                and job["employmentType"] == "INTERNSHIP"
                and job.get("seniorityLevel") == "INTERN"
            ):
                it_intern_jobs.append(job)
            for field in ("title", "description", "requirementsText"):
                assert not any(b in job[field].casefold() for b in banned)
            assert job["province"] in allowed_provinces

    assert len(it_intern_jobs) >= 30
    assert len({job["categoryRef"]["specialization"] for job in it_intern_jobs}) == 6
    it_intern_candidates = [
        candidate
        for candidate in fixture["candidates"]
        if "intern" in candidate["key"] or "thực tập" in candidate["profile"]["headline"].casefold()
    ]
    assert len(it_intern_candidates) >= 13

    employment_counts = Counter(job["employmentType"] for job in all_jobs)
    for emp_type in ("FULL_TIME", "PART_TIME", "CONTRACT", "INTERNSHIP"):
        assert employment_counts[emp_type] >= 8

    work_mode_counts = Counter(job["workMode"] for job in all_jobs)
    for work_mode in ("ONSITE", "HYBRID", "REMOTE"):
        assert work_mode_counts[work_mode] >= 20

    seniority_counts = Counter(job.get("seniorityLevel") for job in all_jobs)
    assert "MID" not in seniority_counts
    for level in ("INTERN", "FRESHER", "JUNIOR", "MIDDLE", "SENIOR", "LEAD", "MANAGER"):
        assert seniority_counts[level] >= 6

    assert len({job["province"] for job in all_jobs}) >= 12
    non_it_industries = {
        job["categoryRef"]["industry"]
        for job in all_jobs
        if job["categoryRef"]["industry"] != "Công nghệ thông tin"
    }
    assert len(non_it_industries) >= 8

    applied_jobs = {
        (app["companySlug"], app["jobIndex"])
        for candidate in fixture["candidates"]
        for app in candidate.get("applications", [])
    }
    applied_companies = {slug for slug, _ in applied_jobs}
    assert active_slugs.issubset(applied_companies)
    assert published_active_jobs.issubset(applied_jobs)

    import json

    draft_schema = json.loads((ROOT / "contracts/schemas/cv-draft-v2.schema.json").read_text(encoding="utf-8"))
    draft_validator = Draft202012Validator(draft_schema)
    for candidate in fixture["candidates"]:
        for draft in candidate.get("drafts", []):
            wrapped = {
                "draftId": "1",
                "candidateUserId": "1",
                "title": draft["title"],
                "templateId": draft["templateId"],
                "accentColor": draft["accentColor"],
                "sectionOrder": draft["sectionOrder"],
                "payload": draft["payload"],
                "createdAt": "2026-12-24T00:00:00Z",
                "updatedAt": "2026-12-24T00:00:00Z",
                "version": 0,
            }
            draft_validator.validate(wrapped)


def test_showcase_dry_run_is_offline_and_accepts_loopback_or_https(monkeypatch, capsys):
    def forbidden(*args, **kwargs):
        raise AssertionError("Dry-run must not open network or subprocesses")

    monkeypatch.setattr(showcase, "HttpClient", forbidden)
    monkeypatch.setattr(showcase.subprocess, "run", forbidden)
    assert showcase.main(["--dry-run", "--gateway-url", "http://127.0.0.1:5173"]) == 0
    assert "41 companies" in capsys.readouterr().out
    assert showcase.main(["--dry-run", "--gateway-url", "https://jobs.example.com"]) == 0


@pytest.mark.parametrize("bad_url", ["http://jobs.example.com", "http://127.0.0.1:5173/api/v2", "https://user:pass@jobs.example.com"])
def test_showcase_rejects_insecure_remote_http_or_path_origins(bad_url):
    with pytest.raises(SystemExit) as exc:
        showcase.main(["--dry-run", "--gateway-url", bad_url])
    assert exc.value.code == 2


def test_showcase_end_to_end_pipeline_is_repeatable_and_covers_all_features(tmp_path):
    fixture = showcase.load_showcase_fixture(FIXTURE)
    api = FakeShowcaseApi()

    real_cv_dir = tmp_path / "real-cvs"
    real_cv_dir.mkdir()
    sample_pdf = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"
    for cand in fixture["candidates"]:
        for cv in cand["cvs"]:
            if cv.get("realCvFile"):
                (real_cv_dir / cv["realCvFile"]).write_bytes(sample_pdf + cv["realCvFile"].encode())

    cat_lookup = showcase.seed_categories(api, "admin-token", fixture["catalog"])
    added_skills = showcase.seed_skills(api, "admin-token", fixture["catalog"]["extraSkills"])
    assert added_skills == len(fixture["catalog"]["extraSkills"])
    enriched_relations = showcase.seed_skill_relations(api, "admin-token", fixture["catalog"]["skillRelations"])
    assert enriched_relations == len(fixture["catalog"]["skillRelations"])

    job_map = showcase.seed_companies_and_jobs(api, "recruiter-token", "admin-token", fixture["companies"], cat_lookup)
    applied_cat_actions = showcase.seed_category_lifecycle(api, "admin-token", fixture["catalog"]["categoryReviewActions"])
    assert applied_cat_actions == 4

    cand_tokens = {c["email"].casefold(): f"cand-{idx}" for idx, c in enumerate(fixture["candidates"])}
    extra_rec_tokens = {r["email"].casefold(): f"rec-{idx}" for idx, r in enumerate(fixture["companyTeam"]["extraRecruiters"])}
    stats = showcase.seed_candidates_and_applications(
        api, cand_tokens, "recruiter-token", fixture["candidates"], job_map, real_cv_dir=real_cv_dir
    )
    team_stats = showcase.seed_company_team(
        api, "recruiter-token", fixture["companies"], fixture["companyTeam"], {**extra_rec_tokens, **cand_tokens}
    )
    skill_lifecycle = showcase.seed_pending_skill_lifecycle(api, "admin-token")
    notif_marked = showcase.seed_notification_read_states(api, [cand_tokens[fixture["candidates"][0]["email"].casefold()], "recruiter-token"])

    assert len(api.companies) == 41
    assert sum(1 for c in api.companies if c["status"] == "ACTIVE") == 35
    assert sum(1 for c in api.companies if c["status"] == "PENDING") == 3
    assert sum(1 for c in api.companies if c["status"] == "SUSPENDED") == 2
    assert sum(1 for c in api.companies if c["status"] == "CLOSED") == 1
    assert stats["avatars"] == len(fixture["candidates"])
    assert stats["drafts"] == 16
    assert stats["applications"] == 278
    assert team_stats == {"members": 4, "pendingInvitations": 4}
    assert skill_lifecycle == {"deferred": 1, "rejected": 1}
    assert notif_marked == 4

    # Verify real-cv-dir PDFs were used and unconfirmed CV stays PARSED
    assert api.uploaded_cv_bytes["Nguyễn Kim Quang — Kỹ sư Backend Java & Spring Boot"].endswith(b"CV162.pdf")
    cand0_cvs = api.cvs[cand_tokens[fixture["candidates"][0]["email"].casefold()]]
    assert sum(1 for cv in cand0_cvs if cv["activeVersion"]["processingStatus"] == "CONFIRMED") == 2
    assert sum(1 for cv in cand0_cvs if cv["activeVersion"]["processingStatus"] == "PARSED") == 1

    observed_stages = {app["status"] for app in api.applications}
    assert observed_stages == {"SUBMITTED", "UNDER_REVIEW", "SHORTLISTED", "INTERVIEW", "OFFERED", "HIRED", "REJECTED", "WITHDRAWN"}

    # Re-run to verify idempotency (zero duplicate companies, jobs, CVs, drafts, applications, or invitations)
    snapshot_counts = (
        len(api.catalog),
        len(api.skills),
        len(api.companies),
        sum(len(v) for v in api.jobs.values()),
        sum(len(v) for v in api.cvs.values()),
        sum(len(v) for v in api.drafts.values()),
        len(api.applications),
        sum(len(v) for v in api.invitations.values()),
    )
    cat_lookup_2 = showcase.seed_categories(api, "admin-token", fixture["catalog"])
    assert showcase.seed_skills(api, "admin-token", fixture["catalog"]["extraSkills"]) == 0
    assert showcase.seed_skill_relations(api, "admin-token", fixture["catalog"]["skillRelations"]) == 0
    job_map_2 = showcase.seed_companies_and_jobs(api, "recruiter-token", "admin-token", fixture["companies"], cat_lookup_2)
    assert showcase.seed_category_lifecycle(api, "admin-token", fixture["catalog"]["categoryReviewActions"]) == 0
    showcase.seed_candidates_and_applications(
        api, cand_tokens, "recruiter-token", fixture["candidates"], job_map_2, real_cv_dir=real_cv_dir
    )
    showcase.seed_company_team(
        api, "recruiter-token", fixture["companies"], fixture["companyTeam"], {**extra_rec_tokens, **cand_tokens}
    )
    assert showcase.seed_pending_skill_lifecycle(api, "admin-token") == {"deferred": 0, "rejected": 0}
    after_counts = (
        len(api.catalog),
        len(api.skills),
        len(api.companies),
        sum(len(v) for v in api.jobs.values()),
        sum(len(v) for v in api.cvs.values()),
        sum(len(v) for v in api.drafts.values()),
        len(api.applications),
        sum(len(v) for v in api.invitations.values()),
    )
    assert after_counts == snapshot_counts


def test_bulk_candidate_identity_and_profile_derivation(tmp_path):
    names: set[str] = set()
    emails: set[str] = set()
    for idx in range(200):
        pdf = tmp_path / f"CV{idx + 1:03d}.pdf"
        ident = showcase.generate_bulk_candidate_identity(pdf, idx)
        assert "demo" not in ident["fullName"].casefold()
        assert "demo" not in ident["email"].casefold()
        assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-", ident["email"])
        assert ident["fullName"] not in names
        assert ident["email"] not in emails
        names.add(ident["fullName"])
        emails.add(ident["email"])

        title, headline, summary = showcase.derive_profile_from_parsed_cv(
            {
                "skills": [{"raw": "Java"}, {"raw": "Spring Boot"}, {"raw": "PostgreSQL"}, {"raw": "Java"}],
                "experiences": [{"titleRaw": "Backend Engineer"}],
            },
            ident,
        )
        assert ident["fullName"] in title
        assert "Backend Developer" in headline and "Java" in headline
        assert "Spring Boot" in summary

        _, empty_headline, empty_summary = showcase.derive_profile_from_parsed_cv({"skills": [], "experiences": []}, ident)
        assert "Kỹ sư Phần mềm" in empty_headline
        assert len(empty_summary) > 20


def test_pick_bulk_jobs_balances_fit_and_spread():
    catalog = [
        {
            "jobId": "1",
            "companySlug": "fpt-software",
            "jobIndex": 0,
            "companyName": "FPT Software",
            "title": "Senior Backend Developer (Java / Spring Boot)",
            "titleLow": "senior backend developer (java / spring boot)",
            "haystack": "senior backend developer java spring boot postgresql docker microservices",
            "matchingSupported": True,
            "targetCap": 36,
        },
        {
            "jobId": "2",
            "companySlug": "vng-corporation",
            "jobIndex": 0,
            "companyName": "VNG Corporation",
            "title": "Senior Golang Distributed Systems Engineer",
            "titleLow": "senior golang distributed systems engineer",
            "haystack": "senior golang distributed systems postgresql kafka kubernetes",
            "matchingSupported": True,
            "targetCap": 12,
        },
        {
            "jobId": "3",
            "companySlug": "isb-vietnam",
            "jobIndex": 1,
            "companyName": "ISB Vietnam",
            "title": "UI/UX Product Designer",
            "titleLow": "ui/ux product designer",
            "haystack": "ui/ux product designer figma wireframe design system",
            "matchingSupported": True,
            "targetCap": 12,
        },
        {
            "jobId": "4",
            "companySlug": "viettel-solutions",
            "jobIndex": 2,
            "companyName": "Viettel Solutions",
            "title": "Account Manager (B2B)",
            "titleLow": "account manager (b2b)",
            "haystack": "account manager b2b sales enterprise",
            "matchingSupported": False,
            "targetCap": 6,
        },
    ]
    counts = {j["jobId"]: 0 for j in catalog}
    picked = showcase.pick_bulk_jobs_for_candidate(
        "bulk-cv001",
        ["java", "spring boot", "postgresql"],
        "Backend Developer",
        catalog,
        counts,
        count=3,
    )
    assert len(picked) == 3
    picked_ids = [j["jobId"] for j, _ in picked]
    assert len(set(picked_ids)) == 3
    assert picked_ids[0] == "1"
    assert picked[0][1] >= picked[2][1]


def test_import_all_real_cvs_mode_against_fake_api(tmp_path, monkeypatch):
    api = FakeShowcaseApi()
    monkeypatch.setattr(showcase, "HttpClient", lambda gw, mp: api)

    real_cv_dir = tmp_path / "real-cvs"
    real_cv_dir.mkdir()
    sample_pdf = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"
    fixture = showcase.load_showcase_fixture(FIXTURE)
    for cand in fixture["candidates"]:
        for cv in cand["cvs"]:
            if cv.get("realCvFile"):
                (real_cv_dir / cv["realCvFile"]).write_bytes(sample_pdf + cv["realCvFile"].encode())
    # Two extra unused real PDFs not in fixture
    (real_cv_dir / "CV199.pdf").write_bytes(sample_pdf + b"CV199.pdf")
    (real_cv_dir / "CV200.pdf").write_bytes(sample_pdf + b"CV200.pdf")

    rc1 = showcase.main([
        "--real-cv-dir", str(real_cv_dir),
        "--import-all-real-cvs",
        "--bulk-apps-per-candidate", "2",
    ])
    assert rc1 == 0

    bulk_tokens = [tok for email, tok in api.accounts.items() if tok.startswith("cand-")]
    assert len(api.companies) == 41
    # Curated fixture plus two additional candidates with a CV and two applications each.
    assert len(api.candidate_profiles) == len(fixture["candidates"]) + 2
    assert sum(len(v) for v in api.cvs.values()) == sum(len(candidate["cvs"]) for candidate in fixture["candidates"]) + 2
    assert len(api.applications) == sum(len(candidate["applications"]) for candidate in fixture["candidates"]) + 4
    assert any("CV199.pdf" in title or "CV199" in title for title in api.uploaded_cv_bytes)
    assert any("CV200.pdf" in title or "CV200" in title for title in api.uploaded_cv_bytes)
    assert len(bulk_tokens) >= 16

    snapshot = (
        len(api.candidate_profiles),
        sum(len(v) for v in api.cvs.values()),
        len(api.applications),
        len(api.companies),
        sum(len(v) for v in api.jobs.values()),
    )
    rc2 = showcase.main([
        "--real-cv-dir", str(real_cv_dir),
        "--import-all-real-cvs",
        "--bulk-apps-per-candidate", "2",
    ])
    assert rc2 == 0
    assert (
        len(api.candidate_profiles),
        sum(len(v) for v in api.cvs.values()),
        len(api.applications),
        len(api.companies),
        sum(len(v) for v in api.jobs.values()),
    ) == snapshot


def test_showcase_default_passwords_and_postgres_reset_flag(monkeypatch):
    parser = showcase.build_parser()
    assert parser.parse_args([]).reset_passwords is False
    assert parser.parse_args(["--reset-passwords"]).reset_passwords is True

    for env_name in (
        "SHOWCASE_ADMIN_PASSWORD",
        "SHOWCASE_RECRUITER_PASSWORD",
        "SHOWCASE_CANDIDATE_PASSWORD",
        "DEMO_ADMIN_PASSWORD",
        "DEMO_RECRUITER_PASSWORD",
        "DEMO_CANDIDATE_PASSWORD",
    ):
        monkeypatch.delenv(env_name, raising=False)

    assert (
        showcase._resolve_password(
            "SHOWCASE_ADMIN_PASSWORD",
            showcase.os.getenv("DEMO_ADMIN_PASSWORD", "12345678"),
            "Admin password",
        )
        == "12345678"
    )
    monkeypatch.setenv("SHOWCASE_ADMIN_PASSWORD", "OverridePass!2026")
    assert (
        showcase._resolve_password(
            "SHOWCASE_ADMIN_PASSWORD",
            showcase.os.getenv("DEMO_ADMIN_PASSWORD", "12345678"),
            "Admin password",
        )
        == "OverridePass!2026"
    )

    captured_sql: list[str] = []

    def fake_run(cmd, *, input, text, capture_output, timeout):
        assert cmd[:4] == ["docker", "exec", "-i", "pg-test"]
        captured_sql.append(input)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(showcase.subprocess, "run", fake_run)
    accounts = [("quantri@smart.local", "12345678", "SYSTEM_ADMIN")]
    showcase.bootstrap_accounts_via_postgres("pg-test", accounts, reset_passwords=False)
    showcase.bootstrap_accounts_via_postgres("pg-test", accounts, reset_passwords=True)

    assert len(captured_sql) == 2
    assert "UPDATE password_credentials" not in captured_sql[0]
    assert "UPDATE password_credentials" in captured_sql[1]
    assert "GREATEST(created_at, CURRENT_TIMESTAMP)" in captured_sql[1]
    assert "version = version + 1" in captured_sql[1]
