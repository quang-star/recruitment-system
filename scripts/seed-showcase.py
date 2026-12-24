#!/usr/bin/env python3
"""Idempotently seed the full realistic showcase dataset for local or Coolify deployments.

All business entities (categories, skills, companies, approvals, jobs, ParsedJDs,
candidate profiles, PDF CVs, ParsedCVs, CV Builder drafts, applications, matching
scores, and Kanban stage transitions) flow strictly through Gateway API v2.

On a Coolify Ubuntu host where real SMTP is configured instead of Mailpit, pass
`--auto-postgres` (or `--postgres-container <container>`) and `--gateway-url http://127.0.0.1:5173`
to bootstrap/activate synthetic `@smart.local` accounts in `auth_db` without
sending bounce emails through your external SMTP provider.
"""
from __future__ import annotations

import argparse
import base64
from datetime import UTC, datetime, timedelta
import getpass
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import sys
import time
from typing import Any, Callable
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import UUID, uuid4, uuid5
import zlib

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA = Path(__file__).with_name("seed-showcase-data.json")
SHOWCASE_NAMESPACE = UUID("6e835566-851c-4a62-8b91-781b39e51944")


class ApiFailure(RuntimeError):
    def __init__(self, status: int, payload: Any, method: str, url: str):
        self.status = status
        self.payload = payload
        message = payload.get("message") if isinstance(payload, dict) else str(payload)
        super().__init__(f"{method} {url} returned HTTP {status}: {message}")


class HttpClient:
    def __init__(self, gateway_url: str, mailpit_url: str):
        self.gateway_url = gateway_url.rstrip("/")
        self.mailpit_url = mailpit_url.rstrip("/")
        self.opener = build_opener(ProxyHandler({}))

    def json(
        self,
        method: str,
        path: str,
        *,
        payload: Any | None = None,
        token: str | None = None,
        headers: dict[str, str] | None = None,
        mailpit: bool = False,
    ) -> Any:
        base = self.mailpit_url if mailpit else self.gateway_url
        url = f"{base}{path}"
        request_headers = {
            "Accept": "application/json",
            "User-Agent": "smart-recruitment-showcase-seed/1.0",
            "X-Correlation-Id": str(uuid4()),
        }
        body = None
        if payload is not None:
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        if token:
            request_headers["Authorization"] = f"Bearer {token}"
        if headers:
            request_headers.update(headers)
        request = Request(url, data=body, headers=request_headers, method=method)
        raw = self._open(request)
        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exception:
            raise RuntimeError(f"{method} {url} returned malformed JSON") from exception

    def multipart_file(
        self,
        path: str,
        filename: str,
        content: bytes,
        content_type: str,
        token: str,
        *,
        extra_fields: dict[str, str] | None = None,
    ) -> Any:
        boundary = f"smart-recruitment-{uuid4().hex}"
        chunks: list[bytes] = []
        for field_name, field_value in (extra_fields or {}).items():
            chunks.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"\r\n\r\n{field_value}\r\n".encode()
            )
        chunks.extend([
            (
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
                f"filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n"
            ).encode(),
            content,
            f"\r\n--{boundary}--\r\n".encode(),
        ])
        body = b"".join(chunks)
        url = f"{self.gateway_url}{path}"
        request = Request(
            url,
            data=body,
            method="POST",
            headers={
                "Accept": "application/json",
                "Authorization": f"Bearer {token}",
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Content-Length": str(len(body)),
                "User-Agent": "smart-recruitment-showcase-seed/1.0",
                "X-Correlation-Id": str(uuid4()),
            },
        )
        raw = self._open(request)
        return json.loads(raw.decode("utf-8"))

    def multipart_pdf(self, path: str, title: str, filename: str, content: bytes, token: str) -> Any:
        return self.multipart_file(
            path,
            filename,
            content,
            "application/pdf",
            token,
            extra_fields={"title": title},
        )

    def bytes(self, path: str, token: str) -> tuple[bytes, dict[str, str]]:
        url = f"{self.gateway_url}{path}"
        request = Request(
            url,
            method="GET",
            headers={
                "Accept": "application/pdf",
                "Authorization": f"Bearer {token}",
                "User-Agent": "smart-recruitment-showcase-seed/1.0",
                "X-Correlation-Id": str(uuid4()),
            },
        )
        try:
            with self.opener.open(request, timeout=30) as response:
                return response.read(), {key.lower(): value for key, value in response.headers.items()}
        except HTTPError as exception:
            raw = exception.read()
            raise ApiFailure(exception.code, self._payload(raw), "GET", url) from exception
        except URLError as exception:
            raise RuntimeError(f"GET {url} failed: {exception.reason}") from exception

    def _open(self, request: Request) -> bytes:
        try:
            with self.opener.open(request, timeout=30) as response:
                return response.read()
        except HTTPError as exception:
            raw = exception.read()
            raise ApiFailure(exception.code, self._payload(raw), request.method, request.full_url) from exception
        except URLError as exception:
            raise RuntimeError(f"{request.method} {request.full_url} failed: {exception.reason}") from exception

    @staticmethod
    def _payload(raw: bytes) -> Any:
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return raw.decode("utf-8", errors="replace")


def wait_for(label: str, operation: Callable[[], Any], timeout: int = 120) -> Any:
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    while time.monotonic() < deadline:
        try:
            value = operation()
            if value is not None:
                return value
        except ApiFailure as exception:
            if exception.status not in {400, 404, 409, 502, 503}:
                raise
            last_error = exception
        time.sleep(2)
    suffix = f" Last response: {last_error}" if last_error else ""
    raise TimeoutError(f"Timed out while waiting for {label}.{suffix}")


def login(client: HttpClient, email: str, password: str) -> dict[str, Any]:
    return client.json(
        "POST",
        "/api/v2/auth/login",
        payload={
            "email": email,
            "password": password,
            "clientType": "WEB",
            "deviceName": "Showcase seed",
        },
    )


def verification_token(client: HttpClient, email: str) -> str | None:
    messages = client.json("GET", "/api/v1/messages", mailpit=True).get("messages", [])
    for message in messages:
        recipients = [recipient.get("Address", "").casefold() for recipient in message.get("To", [])]
        if email.casefold() not in recipients:
            continue
        match = re.search(r"token=([0-9a-f]{64})", message.get("Snippet", ""))
        if match:
            return match.group(1)
    return None


def mailpit_message_ids(client: HttpClient) -> set[str]:
    return {str(m["ID"]) for m in client.json("GET", "/api/v1/messages", mailpit=True).get("messages", [])}


def invitation_token_from_mailpit(
    client: HttpClient,
    email: str,
    previous_ids: set[str],
    *,
    allow_existing: bool = False,
) -> str | None:
    messages = client.json("GET", "/api/v1/messages", mailpit=True).get("messages", [])
    for message in messages:
        msg_id = str(message.get("ID", ""))
        if not allow_existing and msg_id in previous_ids:
            continue
        recipients = [recipient.get("Address", "").casefold() for recipient in message.get("To", [])]
        subject = str(message.get("Subject", "")).casefold()
        if email.casefold() not in recipients:
            continue
        if "invitation" not in subject and "mời" not in subject and "accept-invitation" not in str(message.get("Snippet", "")).casefold():
            continue
        snippet_match = re.search(r"token=([0-9a-f]{64})", message.get("Snippet", ""))
        if snippet_match:
            return snippet_match.group(1)
        for endpoint in (f"/api/v1/message/{msg_id}", f"/api/v2/message/{msg_id}"):
            try:
                detail = client.json("GET", endpoint, mailpit=True)
            except ApiFailure:
                continue
            body_text = f"{detail.get('Text', '')}\n{detail.get('HTML', '')}"
            match = re.search(r"token=([0-9a-f]{64})", body_text)
            if match:
                return match.group(1)
    return None


def ensure_account(client: HttpClient, email: str, password: str, account_type: str) -> dict[str, Any]:
    try:
        session = login(client, email, password)
        print(f"  account {email}: existing active account")
        return session
    except ApiFailure as exception:
        if exception.status != 401:
            raise

    try:
        client.json(
            "POST",
            "/api/v2/auth/register",
            payload={"email": email, "password": password, "accountType": account_type},
        )
        print(f"  account {email}: registered")
    except ApiFailure as exception:
        if exception.status != 409:
            raise

    token = wait_for(f"verification email for {email}", lambda: verification_token(client, email), timeout=30)
    try:
        client.json("POST", "/api/v2/auth/verify-email", payload={"token": token})
        print(f"  account {email}: email verified")
    except ApiFailure as exception:
        if exception.status != 409:
            raise
    return wait_for(f"login for {email}", lambda: login(client, email, password), timeout=30)


def get_or_none(client: HttpClient, path: str, token: str) -> Any | None:
    try:
        return client.json("GET", path, token=token)
    except ApiFailure as exception:
        if exception.status == 404:
            return None
        raise


def ensure_job_published(client: HttpClient, token: str, job: dict[str, Any]) -> dict[str, Any]:
    if job["status"] == "PUBLISHED":
        return job
    if job["status"] != "DRAFT":
        raise RuntimeError(f"Job {job['jobId']} is unexpectedly {job['status']}")

    parsed = wait_for(
        f"ParsedJD {job['jobVersionId']}",
        lambda: get_or_none(client, f"/api/v2/parsed-jds/{job['jobVersionId']}", token),
    )
    if parsed["status"] != "CONFIRMED":
        parsed = client.json(
            "POST",
            f"/api/v2/parsed-jds/{job['jobVersionId']}/confirm",
            token=token,
            payload={"expectedRevisionId": parsed["revisionId"]},
        )
        print(f"    ParsedJD confirmed: {parsed['revisionId']}")

    def publish() -> dict[str, Any] | None:
        current = client.json("GET", f"/api/v2/jobs/{job['jobId']}", token=token)
        if current["status"] == "PUBLISHED":
            return current
        try:
            return client.json(
                "POST",
                f"/api/v2/jobs/{job['jobId']}/publish?version={current['version']}",
                token=token,
            )
        except ApiFailure as exception:
            if exception.status in {400, 409}:
                return None
            raise

    return wait_for(f"publish Job {job['jobId']}", publish)

STAGE_PATHS: dict[str, list[str]] = {
    "SUBMITTED": [],
    "UNDER_REVIEW": ["UNDER_REVIEW"],
    "SHORTLISTED": ["UNDER_REVIEW", "SHORTLISTED"],
    "INTERVIEW": ["UNDER_REVIEW", "SHORTLISTED", "INTERVIEW"],
    "OFFERED": ["UNDER_REVIEW", "SHORTLISTED", "INTERVIEW", "OFFERED"],
    "HIRED": ["UNDER_REVIEW", "SHORTLISTED", "INTERVIEW", "OFFERED", "HIRED"],
    "REJECTED": ["UNDER_REVIEW", "REJECTED"],
    "WITHDRAWN": [],
}
ALLOWED_COMPANY_STATUSES = {"ACTIVE", "PENDING", "SUSPENDED", "CLOSED"}
ALLOWED_JOB_STATUSES = {"PUBLISHED", "DRAFT", "CLOSED"}
ALLOWED_RELATION_TYPES = {"BROADER", "NARROWER", "RELATED", "SUPERSEDES"}
ALLOWED_SKILL_TYPES = {
    "language", "framework", "library", "database", "cloud", "devops",
    "testing", "data_ai", "security", "methodology", "soft_skill", "other",
}
ALLOWED_SKILL_CATEGORIES = {
    "backend", "frontend", "fullstack", "mobile", "devops",
    "data_ai", "qa", "security", "cross_functional",
}


def numeric_id(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,18}", value) or int(value) > 9223372036854775807:
        raise ValueError("API v2 must return positive BIGINT IDs as decimal strings")
    return value


def gateway_origin(value: str) -> str:
    parsed = urlsplit(value)
    loopback = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or (parsed.scheme == "http" and not loopback)
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
    ):
        raise argparse.ArgumentTypeError(
            "Use a loopback http(s) origin (e.g. http://127.0.0.1:5173) or a public https:// origin"
        )
    return value.rstrip("/")


def _key(value: str) -> str:
    return " ".join(value.split()).casefold()


def render_cv_pdf(pdf_spec: dict[str, Any]) -> bytes:
    """Render a clean multi-section embedded-text A4 PDF using 100% Python stdlib."""
    def esc(text: str) -> str:
        ascii_text = text.encode("ascii", errors="ignore").decode("ascii")
        return ascii_text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    def wrap(text: str, width: int = 88) -> list[str]:
        words = text.split()
        lines: list[str] = []
        current = ""
        for word in words:
            if not current:
                current = word
            elif len(current) + 1 + len(word) <= width:
                current += " " + word
            else:
                lines.append(current)
                current = word
        if current:
            lines.append(current)
        return lines or [""]

    ops: list[str] = ["BT", "50 792 Td"]
    ops.append(f"/F2 16 Tf ({esc(pdf_spec['fullName'])}) Tj")
    ops.append("0 -18 Td")
    ops.append(f"/F2 11 Tf ({esc(pdf_spec['headline'])}) Tj")
    ops.append("0 -15 Td")
    ops.append(f"/F1 9.5 Tf ({esc(pdf_spec['contactLine'])}) Tj")
    ops.append("0 -18 Td")

    sections = [
        ("Professional Summary", [pdf_spec["summary"]]),
        ("Work Experience", list(pdf_spec["experience"])),
        ("Technical Skills", [pdf_spec["skills"]]),
        ("Projects", list(pdf_spec.get("projects", []))),
        ("Education", list(pdf_spec["education"])),
        ("Languages", list(pdf_spec["languages"])),
        ("Certifications", list(pdf_spec.get("certificates", []))),
    ]
    for heading, items in sections:
        if not items:
            continue
        ops.append(f"/F2 11 Tf ({esc(heading)}) Tj")
        ops.append("0 -14 Td")
        ops.append("/F1 9.5 Tf")
        for item in items:
            for line in wrap(str(item), 90):
                ops.append(f"({esc(line)}) Tj")
                ops.append("0 -12.5 Td")
        ops.append("0 -5 Td")
    ops.append("ET")
    stream_bytes = "\n".join(ops).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            b"/Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>"
        ),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
        f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("latin-1") + stream_bytes + b"\nendstream",
    ]
    doc = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for idx, obj in enumerate(objects, start=1):
        offsets.append(len(doc))
        doc.extend(f"{idx} 0 obj\n".encode("latin-1"))
        doc.extend(obj)
        doc.extend(b"\nendobj\n")
    xref = len(doc)
    doc.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("latin-1"))
    for offset in offsets[1:]:
        doc.extend(f"{offset:010d} 00000 n \n".encode("latin-1"))
    doc.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("latin-1")
    )
    return bytes(doc)


def render_avatar_png(avatar_spec: dict[str, Any]) -> bytes:
    """Render a crisp 256x256 studio monogram PNG avatar (Pillow with stdlib fallback)."""
    initials = str(avatar_spec.get("initials", "UV"))[:3].upper()
    bg_hex = str(avatar_spec.get("bg", "#0F766E")).lstrip("#")
    accent_hex = str(avatar_spec.get("accent", "#5EEAD4")).lstrip("#")
    bg_rgb = tuple(int(bg_hex[i:i + 2], 16) for i in (0, 2, 4))
    accent_rgb = tuple(int(accent_hex[i:i + 2], 16) for i in (0, 2, 4))
    try:
        from PIL import Image, ImageDraw, ImageFont

        size = 256
        img = Image.new("RGB", (size, size), bg_rgb)
        draw = ImageDraw.Draw(img)
        inner_rgb = tuple(min(255, c + 16) for c in bg_rgb)
        draw.ellipse((14, 14, size - 14, size - 14), outline=accent_rgb, width=8)
        draw.ellipse((28, 28, size - 28, size - 28), fill=inner_rgb)
        font = None
        for candidate_font in (
            ROOT / "web" / "public" / "fonts" / "noto-sans" / "NotoSans-Bold.ttf",
            Path("C:/Windows/Fonts/arialbd.ttf"),
        ):
            if candidate_font.is_file():
                font = ImageFont.truetype(str(candidate_font), 96)
                break
        if font is None:
            font = ImageFont.load_default()
        bbox = draw.textbbox((0, 0), initials, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        draw.text(((size - tw) / 2 - bbox[0], (size - th) / 2 - bbox[1] - 4), initials, fill=(255, 255, 255), font=font)
        out = io.BytesIO()
        img.save(out, format="PNG")
        return out.getvalue()
    except Exception:
        # Minimal valid 64x64 solid-color PNG using Python stdlib only
        w = h = 64
        row = b"\x00" + bytes(bg_rgb) * w
        raw = row * h
        def chunk(tag: bytes, data: bytes) -> bytes:
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
        return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def load_showcase_fixture(path: Path, *, web_public_dir: Path | None = None) -> dict[str, Any]:
    raw_text = path.read_text(encoding="utf-8")
    if re.search(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", raw_text):
        raise ValueError("Showcase fixture must not hardcode UUID identities")
    payload = json.loads(raw_text)
    if not isinstance(payload, dict) or payload.get("schemaVersion") != "showcase-seed/1.0" or payload.get("synthetic") is not True:
        raise ValueError("Expected synthetic showcase-seed/1.0 fixture")

    catalog = payload.get("catalog")
    companies = payload.get("companies")
    candidates = payload.get("candidates")
    if not isinstance(catalog, dict) or not isinstance(companies, list) or not isinstance(candidates, list):
        raise ValueError("Invalid top-level showcase fixture sections")
    if not 1 <= len(companies) <= 100:
        raise ValueError("Fixture must contain 1–100 companies")

    for skill in catalog.get("extraSkills", []):
        if skill.get("type") not in ALLOWED_SKILL_TYPES or skill.get("category") not in ALLOWED_SKILL_CATEGORIES:
            raise ValueError(f"Invalid skill type/category for {skill.get('name')}")
        if not isinstance(skill.get("name"), str) or not 1 <= len(skill["name"].strip()) <= 160:
            raise ValueError("Invalid skill name")
    for rel in catalog.get("skillRelations", []):
        if rel.get("type") not in ALLOWED_RELATION_TYPES or not rel.get("source") or not rel.get("target"):
            raise ValueError(f"Invalid skill relation: {rel}")

    public_dir = web_public_dir if web_public_dir is not None else (ROOT / "web" / "public")
    slugs: set[str] = set()
    regs: set[str] = set()
    company_map: dict[str, dict[str, Any]] = {}

    for group in companies:
        if not isinstance(group, dict) or not isinstance(group.get("approve"), bool):
            raise ValueError("Each company group requires boolean approve")
        target_company_status = group.get("targetStatus") or ("ACTIVE" if group["approve"] else "PENDING")
        if target_company_status not in ALLOWED_COMPANY_STATUSES:
            raise ValueError(f"Invalid company targetStatus: {target_company_status}")
        company = group.get("company")
        jobs = group.get("jobs")
        if not isinstance(company, dict) or not isinstance(jobs, list) or not jobs:
            raise ValueError("Each company group requires company object and non-empty jobs")
        if {"id", "public_id", "publicId", "companyId", "status", "verificationStatus"}.intersection(company):
            raise ValueError("Company fixture must not force IDs or review statuses")
        slug = company.get("slug", "")
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or slug in slugs:
            raise ValueError(f"Invalid or duplicate company slug: {slug}")
        slugs.add(slug)
        reg = company.get("registrationNumber")
        if not isinstance(reg, str) or not reg.strip() or reg in regs:
            raise ValueError(f"Invalid or duplicate registrationNumber on {slug}")
        regs.add(reg)
        for media_key in ("logoUrl", "coverImageUrl"):
            media = company.get(media_key, "")
            if not isinstance(media, str) or not media.startswith("/") or media.startswith("//") or ".." in media:
                raise ValueError(f"Invalid {media_key} on {slug}")
            if public_dir.is_dir() and not (public_dir / media.lstrip("/")).is_file():
                raise ValueError(f"Missing static asset {media} for {slug}")
        seen_titles: set[str] = set()
        for job in jobs:
            if {"id", "jobId", "jobVersionId", "status"}.intersection(job):
                raise ValueError("Job fixture must not force IDs or status")
            if job.get("externalAiConsent") is not False:
                raise ValueError("Showcase seeding must keep externalAiConsent=False")
            target_job_status = job.get("targetJobStatus") or ("PUBLISHED" if target_company_status == "ACTIVE" else "DRAFT")
            if target_job_status not in ALLOWED_JOB_STATUSES:
                raise ValueError(f"Invalid targetJobStatus in {slug}: {target_job_status}")
            title = job.get("title", "")
            if not isinstance(title, str) or not title.strip() or len(title) > 240 or title in seen_titles:
                raise ValueError(f"Invalid or duplicate job title in {slug}: {title}")
            seen_titles.add(title)
            if job.get("workMode") not in {"ONSITE", "HYBRID", "REMOTE"}:
                raise ValueError(f"Invalid workMode in {slug}: {title}")
            if job.get("employmentType") not in {"FULL_TIME", "PART_TIME", "CONTRACT", "INTERNSHIP"}:
                raise ValueError(f"Invalid employmentType in {slug}: {title}")
            if not isinstance(job.get("categoryRef"), dict):
                raise ValueError(f"Missing categoryRef in {slug}: {title}")
        company_map[slug] = group

    seen_emails: set[str] = set()
    for cand in candidates:
        email = str(cand.get("email", "")).strip().casefold()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or email in seen_emails:
            raise ValueError(f"Candidate emails in showcase fixture must be unique valid addresses: {email}")
        seen_emails.add(email)
        cvs = cand.get("cvs", [])
        if not isinstance(cvs, list) or not cvs:
            raise ValueError(f"Candidate {email} requires at least one CV")
        cv_map = {cv["key"]: cv for cv in cvs}
        for cv in cvs:
            pdf_bytes = render_cv_pdf(cv["pdfContent"])
            if not pdf_bytes.startswith(b"%PDF-1.4"):
                raise ValueError(f"Failed to render valid PDF for {email}")
        seen_apps: set[tuple[str, int]] = set()
        for app in cand.get("applications", []):
            target_slug = app.get("companySlug")
            idx = app.get("jobIndex")
            if target_slug not in company_map:
                raise ValueError(f"Application references invalid company {target_slug}")
            target_group = company_map[target_slug]
            target_company_status = target_group.get("targetStatus") or ("ACTIVE" if target_group["approve"] else "PENDING")
            if target_company_status != "ACTIVE":
                raise ValueError(f"Application references non-ACTIVE company {target_slug}")
            if not isinstance(idx, int) or not 0 <= idx < len(target_group["jobs"]):
                raise ValueError(f"Invalid jobIndex {idx} for {target_slug}")
            target_job = target_group["jobs"][idx]
            if target_job.get("targetJobStatus", "PUBLISHED") != "PUBLISHED":
                raise ValueError(f"Application references non-PUBLISHED job {(target_slug, idx)}")
            if (target_slug, idx) in seen_apps:
                raise ValueError(f"Duplicate application target {(target_slug, idx)} for {email}")
            seen_apps.add((target_slug, idx))
            cv_key = app.get("cvKey")
            if cv_key not in cv_map or not cv_map[cv_key].get("confirm", True):
                raise ValueError(f"Application references unknown or unconfirmed cvKey {cv_key} for {email}")
            if app.get("targetStage") not in STAGE_PATHS:
                raise ValueError(f"Invalid targetStage {app.get('targetStage')}")
    return payload


def detect_postgres_container() -> str:
    proc = subprocess.run(
        ["docker", "ps", "--filter", "status=running", "--format", "{{.Names}}\t{{.Image}}"],
        capture_output=True, text=True, check=True, timeout=15,
    )
    matches: list[str] = []
    for line in proc.stdout.splitlines():
        parts = line.strip().split("\t")
        if len(parts) != 2:
            continue
        name, image = parts
        if "postgres" not in image.lower():
            continue
        probe = subprocess.run(
            ["docker", "exec", name, "psql", "-U", "platform_admin", "-d", "auth_db", "-tAc", "SELECT 1"],
            capture_output=True, text=True, timeout=10,
        )
        if probe.returncode == 0 and probe.stdout.strip() == "1":
            matches.append(name)
    if len(matches) != 1:
        raise RuntimeError(
            f"Expected exactly 1 running postgres container with auth_db, found {len(matches)}: {matches}. "
            "Pass --postgres-container <container-name> explicitly."
        )
    return matches[0]


def bootstrap_accounts_via_postgres(
    container: str,
    accounts: list[tuple[str, str, str]],
    *,
    grant_admin_email: str | None = None,
    reset_passwords: bool = False,
) -> None:
    """Activate/provision seed accounts in auth_db via pgcrypto without triggering external SMTP."""
    bf_cost = 10 if len(accounts) > 30 else 12
    statements = ["CREATE EXTENSION IF NOT EXISTS pgcrypto;"]
    for email, password, role_code in accounts:
        if role_code not in {"CANDIDATE", "RECRUITER", "SYSTEM_ADMIN"}:
            raise ValueError(f"Unsupported role {role_code}")
        email_b64 = base64.b64encode(email.strip().encode("utf-8")).decode("ascii")
        norm_b64 = base64.b64encode(email.strip().casefold().encode("utf-8")).decode("ascii")
        pwd_b64 = base64.b64encode(password.encode("utf-8")).decode("ascii")
        reset_branch = (
            f"""
    ELSE
        UPDATE password_credentials
           SET password_hash = crypt(v_pwd, gen_salt('bf', {bf_cost})),
               hash_algorithm = 'BCRYPT',
               password_changed_at = GREATEST(created_at, CURRENT_TIMESTAMP),
               failed_attempt_count = 0,
               last_failed_at = NULL,
               locked_until = NULL,
               must_change_password = FALSE,
               updated_at = GREATEST(created_at, CURRENT_TIMESTAMP),
               version = version + 1
         WHERE user_id = v_uid;"""
            if reset_passwords
            else ""
        )
        statements.append(f"""
DO $$
DECLARE
    v_email TEXT := convert_from(decode('{email_b64}', 'base64'), 'UTF8');
    v_norm  TEXT := convert_from(decode('{norm_b64}', 'base64'), 'UTF8');
    v_pwd   TEXT := convert_from(decode('{pwd_b64}', 'base64'), 'UTF8');
    v_uid   BIGINT;
    v_rid   BIGINT;
BEGIN
    SELECT id INTO v_uid FROM auth_users WHERE normalized_email = v_norm;
    IF v_uid IS NULL THEN
        INSERT INTO auth_users (email, normalized_email, status, email_verified_at, created_at, updated_at, version)
        VALUES (v_email, v_norm, 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 0)
        RETURNING id INTO v_uid;
    ELSE
        UPDATE auth_users
           SET status = 'ACTIVE',
               email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP),
               updated_at = GREATEST(updated_at, CURRENT_TIMESTAMP)
         WHERE id = v_uid AND status = 'PENDING';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM password_credentials WHERE user_id = v_uid) THEN
        INSERT INTO password_credentials (
            user_id, password_hash, hash_algorithm, password_changed_at, created_at, updated_at, version
        ) VALUES (
            v_uid, crypt(v_pwd, gen_salt('bf', {bf_cost})), 'BCRYPT',
            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 0
        );{reset_branch}
    END IF;

    SELECT id INTO v_rid FROM roles WHERE code = '{role_code}';
    IF v_rid IS NULL THEN
        RAISE EXCEPTION 'Missing system role {role_code}';
    END IF;
    INSERT INTO user_roles (user_id, role_id, assigned_at)
    VALUES (v_uid, v_rid, CURRENT_TIMESTAMP)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END $$;
""")

    if grant_admin_email:
        grant_b64 = base64.b64encode(grant_admin_email.strip().casefold().encode("utf-8")).decode("ascii")
        statements.append(f"""
DO $$
DECLARE
    v_norm TEXT := convert_from(decode('{grant_b64}', 'base64'), 'UTF8');
    v_uid  BIGINT;
    v_rid  BIGINT;
BEGIN
    SELECT id INTO v_uid FROM auth_users WHERE normalized_email = v_norm AND status = 'ACTIVE';
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Active user not found for --grant-admin-email: %', v_norm;
    END IF;
    SELECT id INTO v_rid FROM roles WHERE code = 'SYSTEM_ADMIN';
    INSERT INTO user_roles (user_id, role_id, assigned_at)
    VALUES (v_uid, v_rid, CURRENT_TIMESTAMP)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END $$;
""")

    sql = "\n".join(statements)
    proc = subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "platform_admin", "-d", "auth_db"],
        input=sql, text=True, capture_output=True, timeout=240,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"PostgreSQL account bootstrap failed in container {container}")
    print(f"  auth_db bootstrap complete via container '{container}' ({len(accounts)} accounts verified)")


def seed_categories(client: Any, admin_token: str, catalog_spec: dict[str, Any]) -> dict[tuple[str, str | None, str], str]:
    entries = client.json("GET", "/api/v2/dashboard/catalog", token=admin_token)
    lookup: dict[tuple[str, str | None, str], str] = {}
    for entry in entries:
        if entry.get("status") == "ACTIVE":
            parent = numeric_id(entry["parentId"]) if entry.get("parentId") is not None else None
            lookup[(entry["kind"], parent, _key(entry["name"]))] = numeric_id(entry["id"])

    def ensure_cat(kind: str, parent_id: str | None, name: str) -> str:
        k = (kind, parent_id, _key(name))
        if k in lookup:
            return lookup[k]
        created = client.json(
            "POST",
            "/api/v2/dashboard/catalog",
            token=admin_token,
            payload={
                "kind": kind,
                "parentId": parent_id,
                "name": name,
                "reason": "Khởi tạo danh mục ngành nghề chuẩn cho cổng tuyển dụng.",
            },
        )
        cid = numeric_id(created["id"])
        lookup[k] = cid
        return cid

    it_id = ensure_cat("INDUSTRY", None, "Công nghệ thông tin")
    created_count = 0
    before_size = len(lookup)
    for spec in catalog_spec.get("itExtraSpecializations", []):
        spec_id = ensure_cat("SPECIALIZATION", it_id, spec["name"])
        for pos in spec.get("positions", []):
            ensure_cat("POSITION", spec_id, pos)

    for ind in catalog_spec.get("nonItIndustries", []):
        ind_id = ensure_cat("INDUSTRY", None, ind["name"])
        for spec in ind.get("specializations", []):
            spec_id = ensure_cat("SPECIALIZATION", ind_id, spec["name"])
            for pos in spec.get("positions", []):
                ensure_cat("POSITION", spec_id, pos)

    created_count = len(lookup) - before_size
    print(f"  job categories ready: {len(lookup)} active nodes ({created_count} newly created)")
    return lookup


def seed_skills(client: Any, admin_token: str, extra_skills: list[dict[str, Any]]) -> int:
    state = client.json("GET", "/api/v2/taxonomy/skills", token=admin_token)
    version = int(state["version"])
    known_terms: set[str] = set()
    for skill in state.get("skills", []):
        if skill.get("status") in {"ACTIVE", "PENDING", "DEFERRED"}:
            known_terms.add(_key(skill["canonicalName"]))
            known_terms.add(_key(skill["normalizedName"]))
            for alias in skill.get("aliases", []):
                val = alias["value"] if isinstance(alias, dict) else str(alias)
                known_terms.add(_key(val))

    added = 0
    for item in extra_skills:
        if not item.get("approve", True):
            continue
        terms = [_key(item["name"]), *(_key(a) for a in item.get("aliases", []))]
        if any(t in known_terms for t in terms):
            continue
        resp = client.json(
            "POST",
            "/api/v2/taxonomy/skills",
            token=admin_token,
            payload={
                "version": version,
                "action": "CREATE",
                "name": item["name"],
                "type": item["type"],
                "category": item["category"],
                "aliases": item.get("aliases", []),
                "reason": "Mở rộng bộ từ điển kỹ năng CNTT phục vụ trích xuất và đối sánh hồ sơ.",
            },
        )
        version = int(resp["version"])
        known_terms.update(terms)
        added += 1
    print(f"  skill taxonomy ready: +{added} new canonical IT skills (catalog v{version})")
    return added


def seed_skill_relations(client: Any, admin_token: str, relations_spec: list[dict[str, Any]]) -> int:
    if not relations_spec:
        return 0
    state = client.json("GET", "/api/v2/taxonomy/skills", token=admin_token)
    version = int(state["version"])
    by_name = {
        _key(skill["canonicalName"]): skill
        for skill in state.get("skills", [])
        if skill.get("status") == "ACTIVE"
    }
    grouped: dict[str, list[dict[str, str]]] = {}
    for rel in relations_spec:
        src = by_name.get(_key(rel["source"]))
        dst = by_name.get(_key(rel["target"]))
        if not src or not dst or src["stableId"] == dst["stableId"]:
            continue
        grouped.setdefault(src["stableId"], []).append({"type": rel["type"], "targetSkillId": str(dst["stableId"])})

    updated = 0
    for skill in state.get("skills", []):
        sid = str(skill["stableId"])
        desired = grouped.get(sid)
        if not desired:
            continue
        existing = list(skill.get("relations", []))
        existing_pairs = {(r["type"], str(r["targetSkillId"])) for r in existing}
        to_add = [r for r in desired if (r["type"], r["targetSkillId"]) not in existing_pairs]
        if not to_add:
            continue
        resp = client.json(
            "POST",
            "/api/v2/taxonomy/skills",
            token=admin_token,
            payload={
                "version": version,
                "action": "EDIT",
                "skillId": sid,
                "name": skill["canonicalName"],
                "aliases": [a["value"] if isinstance(a, dict) else str(a) for a in skill.get("aliases", [])],
                "type": skill["type"],
                "category": skill["category"],
                "relations": [*existing, *to_add],
                "reason": "Bổ sung quan hệ phân cấp và liên kết kỹ năng trong cây từ điển CNTT.",
            },
        )
        version = int(resp["version"])
        updated += 1
    print(f"  skill relations ready: {updated} skills enriched (catalog v{version})")
    return updated


def seed_pending_skill_lifecycle(client: Any, admin_token: str) -> dict[str, int]:
    """Ensure Admin pending-skill queue has PENDING items plus sample DEFERRED/REJECTED history."""
    state = client.json("GET", "/api/v2/taxonomy/skills", token=admin_token)
    version = int(state["version"])
    skills = state.get("skills", [])
    has_deferred = any(s.get("status") == "DEFERRED" for s in skills)
    has_rejected = any(s.get("status") == "REJECTED" for s in skills)
    if has_deferred and has_rejected:
        return {"deferred": 0, "rejected": 0}

    queue_page = client.json("GET", "/api/v2/taxonomy/pending-skills?status=PENDING&size=50", token=admin_token)
    items = queue_page.get("items", [])
    # Keep at least 2 high-occurrence pending skills in PENDING queue for live Admin inspection
    candidates = sorted(items, key=lambda item: (item.get("occurrenceCount", 0), item["skillId"]))
    stats = {"deferred": 0, "rejected": 0}
    idx = 0
    if not has_deferred and len(candidates) - idx >= 3:
        target = candidates[idx]
        idx += 1
        resp = client.json(
            "POST",
            "/api/v2/taxonomy/skills",
            token=admin_token,
            payload={
                "version": version,
                "action": "DEFER",
                "skillId": str(target["skillId"]),
                "reason": "Tạm hoãn chuẩn hóa để theo dõi thêm tần suất xuất hiện trong CV và JD thực tế.",
            },
        )
        version = int(resp["version"])
        stats["deferred"] += 1
    if not has_rejected and len(candidates) - idx >= 3:
        target = candidates[idx]
        idx += 1
        resp = client.json(
            "POST",
            "/api/v2/taxonomy/skills",
            token=admin_token,
            payload={
                "version": version,
                "action": "REJECT",
                "skillId": str(target["skillId"]),
                "reason": "Thuật ngữ quá chung chung hoặc không phải kỹ năng kỹ thuật độc lập cần chuẩn hóa.",
            },
        )
        version = int(resp["version"])
        stats["rejected"] += 1
    print(f"  pending skill lifecycle: +{stats['deferred']} DEFERRED, +{stats['rejected']} REJECTED (catalog v{version})")
    return stats


def resolve_category_choice(
    ref: dict[str, Any],
    cat_lookup: dict[tuple[str, str | None, str], str] | None,
) -> dict[str, Any]:
    if not cat_lookup:
        if ref["industry"] == "Công nghệ thông tin":
            return {"industryId": "1", "positionName": ref["position"]}
        return {
            "industryName": ref["industry"],
            "specializationName": ref["specialization"],
            "positionName": ref["position"],
        }
    ind_id = cat_lookup.get(("INDUSTRY", None, _key(ref["industry"])))
    if not ind_id:
        return {
            "industryName": ref["industry"],
            "specializationName": ref["specialization"],
            "positionName": ref["position"],
        }
    spec_id = cat_lookup.get(("SPECIALIZATION", ind_id, _key(ref["specialization"])))
    if not spec_id:
        return {
            "industryId": ind_id,
            "specializationName": ref["specialization"],
            "positionName": ref["position"],
        }
    if ref.get("proposePosition"):
        return {
            "industryId": ind_id,
            "specializationId": spec_id,
            "positionName": ref["position"],
        }
    pos_id = cat_lookup.get(("POSITION", spec_id, _key(ref["position"])))
    if pos_id:
        return {
            "industryId": ind_id,
            "specializationId": spec_id,
            "positionId": pos_id,
            "positionName": ref["position"],
        }
    return {
        "industryId": ind_id,
        "specializationId": spec_id,
        "positionName": ref["position"],
    }


def publish_manual_job(client: Any, token: str, job: dict[str, Any]) -> dict[str, Any]:
    if job["status"] == "PUBLISHED":
        return job
    current = client.json("GET", f"/api/v2/jobs/{job['jobId']}", token=token)
    if current["status"] == "PUBLISHED":
        return current
    return client.json("POST", f"/api/v2/jobs/{job['jobId']}/publish?version={current['version']}", token=token)


def close_job(client: Any, token: str, job: dict[str, Any]) -> dict[str, Any]:
    if job["status"] == "CLOSED":
        return job
    current = client.json("GET", f"/api/v2/jobs/{job['jobId']}", token=token)
    if current["status"] == "CLOSED":
        return current
    return client.json("POST", f"/api/v2/jobs/{job['jobId']}/close?version={current['version']}", token=token)


def seed_companies_and_jobs(
    client: Any,
    recruiter_token: str,
    admin_token: str | None,
    companies_spec: list[dict[str, Any]],
    cat_lookup: dict[tuple[str, str | None, str], str] | None,
    *,
    deadline_days: int = 90,
    draft_only: bool = False,
) -> dict[tuple[str, int], dict[str, Any]]:
    owned = client.json("GET", "/api/v2/companies", token=recruiter_token)
    by_slug = {item["slug"]: item for item in owned}
    if admin_token:
        closed_page = client.json("GET", "/api/v2/dashboard/companies?status=CLOSED&size=100", token=admin_token)
        for item in closed_page.get("items", []):
            by_slug.setdefault(item["slug"], item)
    deadline = (datetime.now(UTC) + timedelta(days=deadline_days)).isoformat()
    job_index_map: dict[tuple[str, int], dict[str, Any]] = {}
    published_total = 0
    draft_total = 0
    closed_total = 0

    for group in companies_spec:
        spec = group["company"]
        slug = spec["slug"]
        target_company_status = group.get("targetStatus") or ("ACTIVE" if group["approve"] else "PENDING")
        company = by_slug.get(slug)
        if company is None:
            company = client.json("POST", "/api/v2/companies", token=recruiter_token, payload=spec)
            by_slug[slug] = company
        company_id = numeric_id(company["companyId"])

        if company.get("status") == "CLOSED":
            draft_total += len(group["jobs"])
            print(f"  company {slug} (CLOSED): {len(group['jobs'])} jobs preserved")
            continue

        if admin_token and target_company_status in {"ACTIVE", "SUSPENDED"} and company.get("status") == "PENDING":
            company = client.json(
                "POST",
                f"/api/v2/dashboard/companies/{company_id}/approve",
                token=admin_token,
                payload={
                    "version": company["version"],
                    "reason": "Duyệt hồ sơ doanh nghiệp hoạt động trên cổng tuyển dụng.",
                },
            )
            by_slug[slug] = company

        jobs_path = f"/api/v2/companies/{company_id}/jobs"
        existing_jobs = client.json("GET", jobs_path, token=recruiter_token)
        by_title = {item["title"]: item for item in existing_jobs}

        for idx, job_spec in enumerate(group["jobs"]):
            target_job_status = job_spec.get("targetJobStatus") or (
                "PUBLISHED" if target_company_status == "ACTIVE" else "DRAFT"
            )
            job = by_title.get(job_spec["title"])
            if job is None:
                payload = {k: v for k, v in job_spec.items() if k not in {"categoryRef", "targetJobStatus"}}
                payload["category"] = resolve_category_choice(job_spec["categoryRef"], cat_lookup)
                payload["applicationDeadline"] = deadline
                payload["version"] = None
                job = client.json("POST", jobs_path, token=recruiter_token, payload=payload)
                by_title[job_spec["title"]] = job

            numeric_id(job["jobId"])
            numeric_id(job["jobVersionId"])

            if not draft_only and target_company_status == "ACTIVE" and company.get("status") == "ACTIVE":
                if target_job_status in {"PUBLISHED", "CLOSED"} and job["status"] == "DRAFT":
                    if job.get("matchingSupported") is False:
                        job = publish_manual_job(client, recruiter_token, job)
                    else:
                        job = ensure_job_published(client, recruiter_token, job)
                if target_job_status == "CLOSED" and job["status"] == "PUBLISHED":
                    job = close_job(client, recruiter_token, job)
                elif target_job_status == "DRAFT" and job.get("matchingSupported") is not False:
                    wait_for(
                        f"ParsedJD {job['jobVersionId']}",
                        lambda jvid=job["jobVersionId"]: get_or_none(client, f"/api/v2/parsed-jds/{jvid}", recruiter_token),
                    )

            if job["status"] == "PUBLISHED":
                published_total += 1
            elif job["status"] == "CLOSED":
                closed_total += 1
            else:
                draft_total += 1
            job_index_map[(slug, idx)] = job

        if admin_token and target_company_status == "SUSPENDED" and company.get("status") == "ACTIVE":
            company = client.json(
                "POST",
                f"/api/v2/dashboard/companies/{company_id}/suspend",
                token=admin_token,
                payload={
                    "version": company["version"],
                    "reason": group.get("suspendReason") or "Tạm ngưng hoạt động để rà soát hồ sơ doanh nghiệp.",
                },
            )
            by_slug[slug] = company
        elif admin_token and target_company_status == "CLOSED" and company.get("status") == "PENDING":
            company = client.json(
                "POST",
                f"/api/v2/dashboard/companies/{company_id}/reject",
                token=admin_token,
                payload={
                    "version": company["version"],
                    "reason": group.get("rejectReason") or "Từ chối hồ sơ đăng ký do thiếu thông tin doanh nghiệp hợp lệ.",
                },
            )
            by_slug[slug] = company

        print(f"  company {slug} ({company.get('status')}): {len(group['jobs'])} jobs processed")

    print(f"  jobs summary: {published_total} PUBLISHED, {draft_total} DRAFT, {closed_total} CLOSED")
    return job_index_map


def seed_category_lifecycle(
    client: Any,
    admin_token: str,
    actions_spec: list[dict[str, Any]],
) -> int:
    if not actions_spec:
        return 0
    entries = client.json("GET", "/api/v2/dashboard/catalog", token=admin_token)
    by_key: dict[tuple[str, str | None, str], dict[str, Any]] = {}
    for entry in entries:
        parent = numeric_id(entry["parentId"]) if entry.get("parentId") is not None else None
        by_key[(entry["kind"], parent, _key(entry["name"]))] = entry

    applied = 0
    for spec in actions_spec:
        ind = by_key.get(("INDUSTRY", None, _key(spec["industry"])))
        if not ind:
            continue
        parent_id: str | None = numeric_id(ind["id"])
        if spec["kind"] == "POSITION":
            sub = by_key.get(("SPECIALIZATION", parent_id, _key(spec["specialization"])))
            if not sub:
                continue
            parent_id = numeric_id(sub["id"])
        entry = by_key.get((spec["kind"], parent_id, _key(spec["name"])))
        if not entry or entry.get("status") != "PENDING":
            continue
        merge_target_id: str | None = None
        if spec["action"] == "MERGE":
            target = by_key.get((spec["kind"], parent_id, _key(spec["mergeTargetName"])))
            if not target or target.get("status") != "ACTIVE":
                continue
            merge_target_id = numeric_id(target["id"])
        client.json(
            "PUT",
            f"/api/v2/dashboard/catalog/{entry['id']}",
            token=admin_token,
            payload={
                "version": entry["version"],
                "action": spec["action"],
                "mergeTargetId": merge_target_id,
                "reason": spec["reason"],
            },
        )
        applied += 1
    print(f"  category review lifecycle: {applied} actions applied")
    return applied


def provision_invitation_token_via_postgres(container: str, company_id: str, email: str) -> str:
    """When external SMTP bypasses Mailpit, bind a fresh 64-hex token hash to the pending DB invitation."""
    raw_token = secrets.token_hex(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    norm_b64 = base64.b64encode(email.strip().casefold().encode("utf-8")).decode("ascii")
    sql = f"""
UPDATE company_invitations
   SET token_hash = '{token_hash}',
       updated_at = CURRENT_TIMESTAMP
 WHERE company_id = {int(company_id)}
   AND normalized_email = convert_from(decode('{norm_b64}', 'base64'), 'UTF8')
   AND accepted_at IS NULL
   AND revoked_at IS NULL;
"""
    proc = subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "platform_admin", "-d", "core_db"],
        input=sql, text=True, capture_output=True, timeout=30,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to bind invitation token hash in core_db ({container})")
    return raw_token


def seed_company_team(
    client: Any,
    owner_token: str,
    companies_spec: list[dict[str, Any]],
    team_spec: dict[str, Any] | None,
    account_tokens: dict[str, str],
    *,
    pg_container: str | None = None,
) -> dict[str, int]:
    if not team_spec or not team_spec.get("invitations"):
        return {"members": 0, "pendingInvitations": 0}
    owned = client.json("GET", "/api/v2/companies", token=owner_token)
    by_slug = {item["slug"]: item for item in owned}
    stats = {"members": 0, "pendingInvitations": 0}

    for inv in team_spec["invitations"]:
        company = by_slug.get(inv["companySlug"])
        if not company:
            continue
        cid = numeric_id(company["companyId"])
        email = inv["email"].strip().casefold()
        members = client.json("GET", f"/api/v2/companies/{cid}/members", token=owner_token)
        invitations = client.json("GET", f"/api/v2/companies/{cid}/invitations", token=owner_token)

        existing_pending = next(
            (
                item for item in invitations
                if item["email"].casefold() == email and not item.get("acceptedAt") and not item.get("revokedAt")
            ),
            None,
        )
        already_accepted = any(
            item["email"].casefold() == email and item.get("acceptedAt")
            for item in invitations
        )
        accept_mode = inv.get("acceptAs")

        if accept_mode is None:
            if not existing_pending and not already_accepted:
                client.json(
                    "POST",
                    f"/api/v2/companies/{cid}/invitations",
                    token=owner_token,
                    payload={"email": email, "role": inv["inviteRole"]},
                )
            stats["pendingInvitations"] += 1
            continue

        invitee_token = account_tokens.get(email)
        if not invitee_token:
            continue
        accepted_inv = next(
            (item for item in invitations if item["email"].casefold() == email and item.get("acceptedByUserId")),
            None,
        )
        in_company = bool(
            accepted_inv
            and any(str(m["userId"]) == str(accepted_inv["acceptedByUserId"]) and m["status"] != "LEFT" for m in members)
        )
        if not in_company:
            before_ids: set[str] = set()
            allow_existing = True
            mailpit_ok = True
            try:
                before_ids = mailpit_message_ids(client)
            except Exception:
                mailpit_ok = False
            if not existing_pending:
                allow_existing = False
                client.json(
                    "POST",
                    f"/api/v2/companies/{cid}/invitations",
                    token=owner_token,
                    payload={"email": email, "role": inv["inviteRole"]},
                )
            token: str | None = None
            if mailpit_ok:
                try:
                    token = wait_for(
                        f"company invitation email for {email}",
                        lambda em=email, bids=before_ids, ae=allow_existing: invitation_token_from_mailpit(
                            client, em, bids, allow_existing=ae
                        ),
                        timeout=6,
                    )
                except TimeoutError:
                    token = None
            if token is None and pg_container:
                token = provision_invitation_token_via_postgres(pg_container, cid, email)
            if token is None:
                print(f"  company team warning: no invitation token available for {email}; leaving invitation pending")
                continue
            accept_path = (
                "/api/v2/auth/company-invitations/accept"
                if accept_mode == "CANDIDATE_DUAL_ROLE"
                else "/api/v2/companies/invitations/accept"
            )
            client.json("POST", accept_path, token=invitee_token, payload={"token": token})

        # Ensure desired role/status if specified
        members = client.json("GET", f"/api/v2/companies/{cid}/members", token=owner_token)
        accepted_inv = next(
            (item for item in client.json("GET", f"/api/v2/companies/{cid}/invitations", token=owner_token)
             if item["email"].casefold() == email and item.get("acceptedByUserId")),
            None,
        )
        if accepted_inv:
            target_uid = str(accepted_inv["acceptedByUserId"])
            member = next((m for m in members if str(m["userId"]) == target_uid and m["status"] != "LEFT"), None)
            desired_role = inv.get("finalRole")
            desired_status = inv.get("finalStatus", "ACTIVE")
            if member and desired_role and (member["role"] != desired_role or member["status"] != desired_status):
                client.json(
                    "PATCH",
                    f"/api/v2/companies/{cid}/members/{member['memberId']}",
                    token=owner_token,
                    payload={"role": desired_role, "status": desired_status, "version": member["version"]},
                )
        stats["members"] += 1

    print(f"  company team ready: {stats['members']} invited members active, {stats['pendingInvitations']} pending invitations")
    return stats


def ensure_candidate_cv(
    client: Any,
    token: str,
    cv_spec: dict[str, Any],
    existing_cvs: list[dict[str, Any]],
    *,
    real_cv_dir: Path | None = None,
) -> dict[str, Any]:
    cv = next((item for item in existing_cvs if item["title"] == cv_spec["title"]), None)
    if cv is None:
        pdf_bytes: bytes | None = None
        real_name = cv_spec.get("realCvFile")
        if real_cv_dir is not None and real_name:
            real_path = real_cv_dir / str(real_name)
            if real_path.is_file() and real_path.stat().st_size <= 8 * 1024 * 1024:
                candidate_bytes = real_path.read_bytes()
                if candidate_bytes.startswith(b"%PDF-"):
                    pdf_bytes = candidate_bytes
        if pdf_bytes is None:
            pdf_bytes = render_cv_pdf(cv_spec["pdfContent"])
        cv = client.multipart_pdf("/api/v2/cvs", cv_spec["title"], cv_spec["filename"], pdf_bytes, token)
        existing_cvs.append(cv)
    version_id = numeric_id(cv["activeVersion"]["cvVersionId"])
    parsed = wait_for(
        f"ParsedCV {version_id}",
        lambda: get_or_none(client, f"/api/v2/parsed-cvs/{version_id}", token),
    )
    if not cv_spec.get("confirm", True):
        return client.json("GET", f"/api/v2/cvs/{cv['cvId']}", token=token)

    if parsed["status"] != "CONFIRMED":
        client.json(
            "POST",
            f"/api/v2/parsed-cvs/{version_id}/confirm",
            token=token,
            payload={"expectedRevisionId": parsed["revisionId"]},
        )

    def confirmed() -> dict[str, Any] | None:
        current = client.json("GET", f"/api/v2/cvs/{cv['cvId']}", token=token)
        return current if current["activeVersion"]["processingStatus"] == "CONFIRMED" else None

    return wait_for(f"Core CV confirmation {version_id}", confirmed)


def advance_application_stage(
    client: Any,
    recruiter_token: str,
    candidate_token: str,
    application: dict[str, Any],
    target_stage: str,
    final_reason: str | None,
    withdraw_reason: str | None = None,
) -> dict[str, Any]:
    if application["status"] == target_stage:
        return application
    if application["status"] in {"HIRED", "REJECTED", "WITHDRAWN"}:
        return application

    if target_stage == "WITHDRAWN":
        return client.json(
            "POST",
            f"/api/v2/candidate/applications/{application['applicationId']}/withdraw",
            token=candidate_token,
            payload={
                "reason": withdraw_reason or "Ứng viên chủ động rút hồ sơ để tập trung vào lựa chọn phù hợp hơn.",
                "version": application["version"],
            },
        )

    path = STAGE_PATHS[target_stage]
    if not path:
        return application

    start_idx = 0
    if application["status"] in path:
        start_idx = path.index(application["status"]) + 1

    current = application
    for step in path[start_idx:]:
        reason = (
            final_reason
            if step == target_stage and final_reason
            else f"Chuyển hồ sơ sang bước {step} sau đánh giá của bộ phận tuyển dụng."
        )
        current = client.json(
            "PATCH",
            f"/api/v2/recruiter/applications/{current['applicationId']}/status",
            token=recruiter_token,
            payload={"status": step, "reason": reason, "version": current["version"]},
        )
    return current


def seed_candidates_and_applications(
    client: Any,
    candidate_tokens: dict[str, str],
    recruiter_token: str,
    candidates_spec: list[dict[str, Any]],
    job_index_map: dict[tuple[str, int], dict[str, Any]],
    *,
    real_cv_dir: Path | None = None,
) -> dict[str, int]:
    stats = {"profiles": 0, "avatars": 0, "cvs": 0, "drafts": 0, "applications": 0}
    for cand in candidates_spec:
        email = cand["email"].casefold()
        token = candidate_tokens[email]

        existing_profile = get_or_none(client, "/api/v2/candidates/me", token)
        profile_payload = dict(cand["profile"])
        if existing_profile and existing_profile.get("avatarUrl") and not profile_payload.get("avatarUrl"):
            profile_payload["avatarUrl"] = existing_profile["avatarUrl"]
        profile_payload["version"] = existing_profile["version"] if existing_profile else None
        saved_profile = client.json("PUT", "/api/v2/candidates/me", token=token, payload=profile_payload)
        stats["profiles"] += 1

        if cand.get("avatar") and not saved_profile.get("avatarUrl"):
            png_bytes = render_avatar_png(cand["avatar"])
            client.multipart_file(
                f"/api/v2/candidates/me/avatar?version={saved_profile['version']}",
                f"{cand['key']}-avatar.png",
                png_bytes,
                "image/png",
                token,
            )
            stats["avatars"] += 1

        existing_cvs = client.json("GET", "/api/v2/cvs", token=token)
        cv_by_key: dict[str, dict[str, Any]] = {}
        for cv_spec in cand["cvs"]:
            cv_by_key[cv_spec["key"]] = ensure_candidate_cv(
                client, token, cv_spec, existing_cvs, real_cv_dir=real_cv_dir
            )
            stats["cvs"] += 1

        if cand.get("drafts"):
            existing_drafts = client.json("GET", "/api/v2/cvs/drafts", token=token)
            draft_titles = {d["title"] for d in existing_drafts}
            for draft_spec in cand["drafts"]:
                if draft_spec["title"] not in draft_titles:
                    client.json("POST", "/api/v2/cvs/drafts", token=token, payload=draft_spec)
                stats["drafts"] += 1

        existing_apps = client.json("GET", "/api/v2/candidate/applications", token=token)
        apps_by_job = {str(item["jobId"]): item for item in existing_apps}

        for app_spec in cand.get("applications", []):
            job = job_index_map.get((app_spec["companySlug"], app_spec["jobIndex"]))
            if not job or job.get("status") != "PUBLISHED":
                continue
            job_id = str(job["jobId"])
            app = apps_by_job.get(job_id)
            if app is None:
                cv = cv_by_key[app_spec["cvKey"]]
                idem = f"showcase-{uuid5(SHOWCASE_NAMESPACE, f'{email}:{job_id}')}"
                app = client.json(
                    "POST",
                    "/api/v2/candidate/applications",
                    token=token,
                    headers={"Idempotency-Key": idem},
                    payload={
                        "jobId": job_id,
                        "cvId": str(cv["cvId"]),
                        "cvVersionId": str(cv["activeVersion"]["cvVersionId"]),
                        "coverLetter": app_spec.get("coverLetter"),
                        "consentAccepted": True,
                        "policyVersion": "showcase-cv-sharing-v1",
                    },
                )
                apps_by_job[job_id] = app

            if (
                job.get("matchingSupported") is not False
                and app.get("status") != "WITHDRAWN"
                and app.get("cvAccessGranted") is not False
            ):
                wait_for(
                    f"matching result {app['applicationId']}",
                    lambda aid=app["applicationId"]: get_or_none(
                        client, f"/api/v2/applications/{aid}/match", recruiter_token
                    ),
                )

            advance_application_stage(
                client,
                recruiter_token,
                token,
                app,
                app_spec["targetStage"],
                app_spec.get("stageReason"),
                app_spec.get("withdrawReason"),
            )
            stats["applications"] += 1

        print(f"  candidate {email}: {len(cand['cvs'])} CVs, {len(cand.get('applications', []))} applications ready")
    return stats


def seed_notification_read_states(client: Any, tokens: list[str]) -> int:
    marked = 0
    for token in tokens:
        feed = client.json("GET", "/api/v2/notifications?limit=20&offset=0", token=token)
        items = feed.get("items", [])
        total = int(feed.get("totalCount", len(items)))
        unread = int(feed.get("unreadCount", 0))
        if total >= 4 and unread == total:
            for item in reversed(items[-2:]):
                if item.get("readAt") is None:
                    client.json(
                        "PATCH",
                        f"/api/v2/notifications/{item['notificationId']}/read?version={item['version']}",
                        token=token,
                    )
                    marked += 1
    return marked


def upload_optional_local_cv_dir(
    client: Any,
    cv_dir: Path,
    max_files: int,
    token: str,
) -> int:
    if not cv_dir.is_dir():
        raise ValueError(f"--cv-dir does not exist: {cv_dir}")
    files = sorted(p for p in cv_dir.glob("*.pdf") if p.is_file() and p.stat().st_size <= 8 * 1024 * 1024)[:max_files]
    existing_cvs = client.json("GET", "/api/v2/cvs", token=token)
    existing_titles = {item["title"] for item in existing_cvs}
    uploaded = 0
    for idx, pdf_path in enumerate(files, start=1):
        safe_title = f"Local QA Sample CV #{idx:02d}"
        if safe_title in existing_titles:
            continue
        cv = client.multipart_pdf("/api/v2/cvs", safe_title, f"local-qa-cv-{idx:02d}.pdf", pdf_path.read_bytes(), token)
        version_id = numeric_id(cv["activeVersion"]["cvVersionId"])
        parsed = wait_for(
            f"ParsedCV {version_id}",
            lambda vid=version_id: get_or_none(client, f"/api/v2/parsed-cvs/{vid}", token),
        )
        if parsed["status"] != "CONFIRMED":
            client.json(
                "POST",
                f"/api/v2/parsed-cvs/{version_id}/confirm",
                token=token,
                payload={"expectedRevisionId": parsed["revisionId"]},
            )
        uploaded += 1
    print(f"  local --cv-dir import: {uploaded} PDFs uploaded with anonymized titles (externalAiConsent=False)")
    return uploaded


BULK_SURNAMES = (
    "Nguyễn", "Trần", "Lê", "Phạm", "Hoàng",
    "Phan", "Vũ", "Đặng", "Bùi", "Đỗ",
)

BULK_MIDDLE_GIVEN = (
    "Gia Huy", "Thảo Vy", "Hoàng Phúc", "Khánh Linh", "Quốc Bảo",
    "Minh Nhật", "Ngọc Ánh", "Đức Thịnh", "Thu Trang", "Anh Quân",
    "Bảo Trâm", "Tấn Phát", "Hà My", "Trung Kiên", "Phương Thảo",
    "Thành Đạt", "Cẩm Tú", "Hoài Nam", "Quỳnh Như", "Việt Hoàng",
    "Thanh Trúc", "Hữu Phước", "Mai Hương", "Xuân Bách", "Kim Ngân",
)

BULK_LOCATIONS = (
    "Quận Cầu Giấy, Hà Nội",
    "Quận Nam Từ Liêm, Hà Nội",
    "Quận Hai Bà Trưng, Hà Nội",
    "Quận Thanh Xuân, Hà Nội",
    "Quận 1, TP. Hồ Chí Minh",
    "Thành phố Thủ Đức, TP. Hồ Chí Minh",
    "Quận Bình Thạnh, TP. Hồ Chí Minh",
    "Quận 7, TP. Hồ Chí Minh",
    "Quận Hải Châu, Đà Nẵng",
    "Quận Ngũ Hành Sơn, Đà Nẵng",
)

BULK_PALETTES = (
    ("#0F766E", "#FFFFFF"),
    ("#1D4ED8", "#FFFFFF"),
    ("#4338CA", "#FFFFFF"),
    ("#BE123C", "#FFFFFF"),
    ("#B45309", "#FFFFFF"),
    ("#047857", "#FFFFFF"),
    ("#6D28D9", "#FFFFFF"),
    ("#0369A1", "#FFFFFF"),
    ("#9333EA", "#FFFFFF"),
    ("#C2410C", "#FFFFFF"),
    ("#0E7490", "#FFFFFF"),
    ("#334155", "#FFFFFF"),
)

_DOMAIN_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "AI / Machine Learning Engineer",
        ("pytorch", "tensorflow", "machine learning", "deep learning", "nlp", "llm", "computer vision", "scikit-learn", "langchain"),
    ),
    (
        "Data Engineer / Data Analyst",
        ("spark", "airflow", "dbt", "snowflake", "bigquery", "power bi", "tableau", "etl", "pandas", "data warehouse"),
    ),
    (
        "DevOps / Cloud / SRE Engineer",
        ("kubernetes", "k8s", "terraform", "ansible", "jenkins", "prometheus", "grafana", "ci/cd", "helm", "argocd"),
    ),
    (
        "Security / DevSecOps Engineer",
        ("siem", "soc", "pentest", "owasp", "cybersecurity", "devsecops", "burp suite"),
    ),
    (
        "Mobile App Developer",
        ("flutter", "dart", "react native", "kotlin", "swift", "android", "ios"),
    ),
    (
        "QA / QC Automation Engineer",
        ("playwright", "cypress", "selenium", "jmeter", "appium", "qa", "automation testing"),
    ),
    (
        "Embedded / IoT Software Engineer",
        ("embedded", "rtos", "firmware", "stm32", "autosar", "microcontroller"),
    ),
    (
        "UI/UX & Product Designer",
        ("figma", "ui/ux", "wireframe", "design system", "prototype"),
    ),
    (
        "Frontend Developer",
        ("react", "next.js", "vue", "angular", "typescript", "tailwind", "html5", "css3"),
    ),
    (
        "Backend Developer",
        ("java", "spring boot", "golang", "fastapi", "django", ".net", "c#", "node.js", "nestjs", "microservices", "php", "laravel", "postgresql"),
    ),
)

_DOMAIN_MATCH_KEYWORDS: dict[str, tuple[str, ...]] = {
    "AI / Machine Learning Engineer": ("ai", "machine learning", "pytorch", "tensorflow", "llm"),
    "Data Engineer / Data Analyst": ("data", "spark", "airflow", "sql", "bi"),
    "DevOps / Cloud / SRE Engineer": ("devops", "cloud", "sre", "kubernetes", "docker", "aws", "azure"),
    "Security / DevSecOps Engineer": ("security", "devsecops", "siem", "soc"),
    "Mobile App Developer": ("mobile", "flutter", "react native", "kotlin", "android", "ios"),
    "QA / QC Automation Engineer": ("qa", "automation", "playwright", "cypress", "selenium"),
    "Embedded / IoT Software Engineer": ("embedded", "c++", "automotive", "firmware"),
    "UI/UX & Product Designer": ("ui/ux", "designer", "figma", "product"),
    "Frontend Developer": ("frontend", "react", "next.js", "typescript"),
    "Backend Developer": ("backend", "java", "spring boot", "golang", "python", ".net", "node.js"),
}


def _ascii_slug(text: str) -> str:
    replaced = text.replace("đ", "d").replace("Đ", "D")
    normalized = unicodedata.normalize("NFKD", replaced).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^a-z0-9]+", ".", normalized.lower()).strip(".")
    return cleaned or "ungvien"


def discover_unused_real_cvs(
    real_cv_dir: Path,
    candidates_spec: list[dict[str, Any]],
    *,
    limit: int = 0,
) -> list[Path]:
    used = {
        str(cv["realCvFile"])
        for cand in candidates_spec
        for cv in cand.get("cvs", [])
        if cv.get("realCvFile")
    }
    discovered: list[Path] = []
    for pdf_path in sorted(real_cv_dir.glob("*.pdf")):
        if pdf_path.name in used:
            continue
        size = pdf_path.stat().st_size
        if size <= 0 or size > 8 * 1024 * 1024:
            continue
        with pdf_path.open("rb") as handle:
            if not handle.read(5).startswith(b"%PDF-"):
                continue
        discovered.append(pdf_path)
        if limit > 0 and len(discovered) >= limit:
            break
    return discovered


def generate_bulk_candidate_identity(pdf_path: Path, seq_index: int) -> dict[str, Any]:
    surname = BULK_SURNAMES[seq_index % len(BULK_SURNAMES)]
    given_pair = BULK_MIDDLE_GIVEN[(seq_index // len(BULK_SURNAMES)) % len(BULK_MIDDLE_GIVEN)]
    full_name = f"{surname} {given_pair}"
    stem_slug = _ascii_slug(pdf_path.stem)
    digits = "".join(ch for ch in pdf_path.stem if ch.isdigit())
    tag = digits.zfill(3) if digits else f"{seq_index + 1:03d}"
    name_slug = _ascii_slug(full_name)
    email = f"{name_slug}.{tag}@smart.local"
    phone_num = int(digits[-4:]) if digits else (seq_index + 1)
    phone = f"+84901{phone_num:06d}"
    bg, fg = BULK_PALETTES[seq_index % len(BULK_PALETTES)]
    given_word = given_pair.split()[-1]
    initials = f"{surname[0]}{given_word[0]}".upper()
    slug_handle = f"{name_slug.replace('.', '-')}-{tag}"
    return {
        "key": f"bulk-{stem_slug}",
        "stem": pdf_path.stem,
        "fullName": full_name,
        "email": email,
        "phone": phone,
        "location": BULK_LOCATIONS[seq_index % len(BULK_LOCATIONS)],
        "linkedinUrl": f"https://linkedin.com/in/{slug_handle}",
        "githubUrl": f"https://github.com/{slug_handle}",
        "portfolioUrl": "",
        "avatar": {"initials": initials, "bg": bg, "fg": fg},
    }


def _infer_domain_role(skills_lower: list[str], exp_titles_lower: str) -> str:
    combined_skills = " | ".join(skills_lower)
    best_role = "Kỹ sư Phần mềm / Công nghệ thông tin"
    best_score = 0
    for role_label, keywords in _DOMAIN_RULES:
        score = sum(2 for kw in keywords if kw in combined_skills) + sum(3 for kw in keywords if kw in exp_titles_lower)
        if score > best_score:
            best_score = score
            best_role = role_label
    return best_role


def derive_profile_from_parsed_cv(parsed_payload: dict[str, Any], identity: dict[str, Any]) -> tuple[str, str, str]:
    raw_skills: list[str] = []
    seen: set[str] = set()
    for item in parsed_payload.get("skills") or []:
        if not isinstance(item, dict):
            continue
        raw = str(item.get("raw") or "").strip()
        if len(raw) < 2 or not any(ch.isalnum() for ch in raw):
            continue
        low = raw.casefold()
        if low in seen:
            continue
        seen.add(low)
        raw_skills.append(raw)

    experiences = parsed_payload.get("experiences") or []
    exp_titles = [
        str(exp.get("titleRaw") or exp.get("titleCanonical") or "").strip()
        for exp in experiences
        if isinstance(exp, dict) and (exp.get("titleRaw") or exp.get("titleCanonical"))
    ]
    exp_text_lower = " ".join(exp_titles).casefold()
    skills_lower = [s.casefold() for s in raw_skills]
    role_label = _infer_domain_role(skills_lower, exp_text_lower)

    top_three = ", ".join(raw_skills[:3])
    headline = f"{role_label} ({top_three})" if top_three else role_label
    headline = headline[:200]

    top_six = ", ".join(raw_skills[:6])
    exp_clause = f" Đã tham gia vị trí {exp_titles[0]}." if exp_titles else ""
    if top_six:
        summary = (
            f"Ứng viên chuyên ngành {role_label} với thế mạnh kỹ thuật gồm {top_six}."
            f"{exp_clause} Quan tâm các cơ hội phát triển hệ thống thực tế và làm việc nhóm chuyên nghiệp."
        )
    else:
        summary = (
            f"Ứng viên {role_label}, sẵn sàng tham gia các dự án phần mềm và tối ưu quy trình kỹ thuật."
            f"{exp_clause}"
        )
    cv_title = f"{identity['fullName']} — CV ứng tuyển ({identity['stem']})"
    return cv_title[:150], headline, summary[:1200]


def build_published_job_catalog(
    companies: list[dict[str, Any]],
    job_index_map: dict[tuple[str, int], dict[str, Any]],
) -> list[dict[str, Any]]:
    spec_lookup: dict[tuple[str, int], tuple[str, dict[str, Any]]] = {
        (group["company"]["slug"], idx): (group["company"]["displayName"], job_spec)
        for group in companies
        for idx, job_spec in enumerate(group.get("jobs", []))
    }
    priority_caps = {
        ("fpt-software", 0): 36,
        ("fpt-software", 1): 24,
        ("fpt-software", 2): 14,
        ("fpt-software", 3): 8,
    }
    catalog: list[dict[str, Any]] = []
    for (slug, idx), live_job in sorted(job_index_map.items()):
        if live_job.get("status") != "PUBLISHED":
            continue
        company_name, job_spec = spec_lookup[(slug, idx)]
        title = str(live_job.get("title") or job_spec["title"])
        haystack = " ".join(
            [
                title,
                str(job_spec.get("requirementsText") or ""),
                str(job_spec.get("description") or ""),
            ]
        ).casefold()
        matching_supported = live_job.get("matchingSupported", True) is not False
        default_cap = 12 if matching_supported else 6
        catalog.append(
            {
                "jobId": str(live_job["jobId"]),
                "companySlug": slug,
                "jobIndex": idx,
                "companyName": company_name,
                "title": title,
                "titleLow": title.casefold(),
                "haystack": haystack,
                "matchingSupported": matching_supported,
                "targetCap": priority_caps.get((slug, idx), default_cap),
            }
        )
    return catalog


def score_cv_for_job(skills_lower: list[str], role_label: str, job_entry: dict[str, Any]) -> float:
    if not job_entry["matchingSupported"]:
        return 0.5
    title_low = job_entry["titleLow"]
    haystack = job_entry["haystack"]
    score = 0.0
    for skill in skills_lower[:12]:
        if len(skill) < 2:
            continue
        if skill in title_low:
            score += 2.0
        elif skill in haystack:
            score += 1.0
    domain_kws = _DOMAIN_MATCH_KEYWORDS.get(role_label, ())
    if any(kw in title_low for kw in domain_kws):
        score += 3.0
    return score


def _stable_unit(key: str) -> int:
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") % 100


def pick_bulk_jobs_for_candidate(
    cv_key: str,
    skills_lower: list[str],
    role_label: str,
    job_catalog: list[dict[str, Any]],
    job_counts: dict[str, int],
    *,
    count: int = 3,
    existing_job_ids: set[str] | None = None,
) -> list[tuple[dict[str, Any], float]]:
    taken_jobs = set(existing_job_ids or ())
    taken_companies: set[str] = set()
    chosen: list[tuple[dict[str, Any], float]] = []
    it_jobs = [j for j in job_catalog if j["matchingSupported"] and j["jobId"] not in taken_jobs]
    all_available = [j for j in job_catalog if j["jobId"] not in taken_jobs]

    def pick_best(pool: list[dict[str, Any]], *, load_weight: float, prefer_new_company: bool = True) -> dict[str, Any] | None:
        filtered = [j for j in pool if j["jobId"] not in taken_jobs and (not prefer_new_company or j["companySlug"] not in taken_companies)]
        if not filtered:
            filtered = [j for j in pool if j["jobId"] not in taken_jobs]
        if not filtered:
            return None
        return max(
            filtered,
            key=lambda j: (
                score_cv_for_job(skills_lower, role_label, j)
                - load_weight * (job_counts.get(j["jobId"], 0) / max(1, j["targetCap"])),
                j["targetCap"] - job_counts.get(j["jobId"], 0),
                -int(j["jobId"]) if j["jobId"].isdigit() else 0,
            ),
        )

    for slot_idx in range(count):
        if slot_idx < 2 and it_jobs:
            picked = pick_best(it_jobs, load_weight=1.25 if slot_idx == 0 else 1.55)
        else:
            bucket = _stable_unit(f"{cv_key}:slot3")
            underfilled_non_it = [
                j for j in all_available
                if not j["matchingSupported"] and j["jobId"] not in taken_jobs and job_counts.get(j["jobId"], 0) < j["targetCap"]
            ]
            if bucket < 12 and underfilled_non_it:
                picked = max(underfilled_non_it, key=lambda j: j["targetCap"] - job_counts.get(j["jobId"], 0))
            elif bucket < 35 and it_jobs:
                candidates = [j for j in it_jobs if j["jobId"] not in taken_jobs]
                picked = max(
                    candidates,
                    key=lambda j: (
                        (j["targetCap"] - job_counts.get(j["jobId"], 0)) / max(1, j["targetCap"]),
                        -score_cv_for_job(skills_lower, role_label, j),
                    ),
                ) if candidates else None
            else:
                picked = pick_best(all_available, load_weight=2.1)
        if picked is None:
            break
        rel = score_cv_for_job(skills_lower, role_label, picked)
        chosen.append((picked, rel))
        taken_jobs.add(picked["jobId"])
        taken_companies.add(picked["companySlug"])
        job_counts[picked["jobId"]] = job_counts.get(picked["jobId"], 0) + 1
    return chosen


def choose_bulk_stage(cv_key: str, job_id: str, relevance: float) -> tuple[str, str | None]:
    bucket = _stable_unit(f"{cv_key}:{job_id}:stage")
    if relevance >= 4.0:
        if bucket < 25:
            return "SUBMITTED", None
        if bucket < 45:
            return "UNDER_REVIEW", "Hồ sơ đúng trọng tâm kỹ năng, đang được trưởng nhóm kỹ thuật xem xét."
        if bucket < 67:
            return "SHORTLISTED", "Đưa vào danh sách rút gọn để sắp xếp trao đổi chuyên môn."
        if bucket < 85:
            return "INTERVIEW", "Mời tham gia phỏng vấn kỹ thuật cùng hội đồng chuyên môn."
        if bucket < 94:
            return "OFFERED", "Ứng viên đạt kết quả phỏng vấn tốt, đã gửi đề nghị tuyển dụng."
        if bucket < 98:
            return "HIRED", "Ứng viên đã xác nhận nhận việc theo kế hoạch onboarding."
        return "WITHDRAWN", "Ứng viên chủ động rút hồ sơ vì đã nhận đề nghị phù hợp hơn."
    if relevance >= 2.0:
        if bucket < 35:
            return "SUBMITTED", None
        if bucket < 65:
            return "UNDER_REVIEW", "Đang rà soát thêm kinh nghiệm dự án thực tế so với yêu cầu vị trí."
        if bucket < 83:
            return "SHORTLISTED", "Kỹ năng nền tảng đạt yêu cầu, đưa vào danh sách cân nhắc phỏng vấn."
        if bucket < 90:
            return "INTERVIEW", "Hẹn trao đổi ngắn để kiểm tra chiều sâu kỹ thuật."
        if bucket < 98:
            return "REJECTED", "Một số kỹ năng cốt lõi chưa đáp ứng mức kinh nghiệm yêu cầu của dự án."
        return "WITHDRAWN", "Ứng viên xin rút hồ sơ để điều chỉnh định hướng công việc."
    if bucket < 35:
        return "SUBMITTED", None
    if bucket < 60:
        return "UNDER_REVIEW", "Hồ sơ thuộc nhóm kỹ năng khác định hướng chính, đang chờ phân loại thêm."
    if bucket < 95:
        return "REJECTED", "Chuyên môn hiện tại chưa khớp yêu cầu công nghệ cốt lõi của vị trí."
    return "WITHDRAWN", "Ứng viên nhận thấy vị trí chưa phù hợp với định hướng hiện tại."


def _poll_batch_until(
    label: str,
    keys: list[str],
    check_fn: Callable[[str], Any | None],
    *,
    timeout: int = 240,
    stale_timeout: int | None = None,
    allow_partial: bool = False,
    poll_interval: float = 1.5,
) -> dict[str, Any]:
    results: dict[str, Any] = {}
    pending = list(keys)
    deadline = time.monotonic() + timeout
    last_progress = time.monotonic()
    while pending and time.monotonic() < deadline:
        next_pending: list[str] = []
        resolved_here = False
        for key in pending:
            val = check_fn(key)
            if val is not None:
                results[key] = val
                resolved_here = True
            else:
                next_pending.append(key)
        pending = next_pending
        now = time.monotonic()
        if resolved_here:
            last_progress = now
        if not pending:
            break
        if allow_partial and stale_timeout is not None and (now - last_progress) >= stale_timeout:
            print(f"    [warn] {label}: skipping {len(pending)}/{len(keys)} unsettled item(s) after {int(now - last_progress)}s idle")
            return results
        time.sleep(poll_interval)
    if pending:
        if allow_partial:
            print(f"    [warn] {label}: timed out with {len(pending)}/{len(keys)} unsettled item(s); continuing")
            return results
        raise TimeoutError(f"Timed out waiting for {label}: {len(pending)}/{len(keys)} still pending")
    return results


def _login_account(
    client: Any,
    email: str,
    password: str,
    *,
    use_postgres: bool,
    role_code: str = "CANDIDATE",
) -> str:
    if use_postgres:
        return login(client, email, password)["accessToken"]
    return ensure_account(client, email, password, role_code)["accessToken"]


def seed_bulk_real_cvs(
    client: Any,
    *,
    real_cv_dir: Path,
    candidates_spec: list[dict[str, Any]],
    companies: list[dict[str, Any]],
    job_index_map: dict[tuple[str, int], dict[str, Any]],
    candidate_password: str,
    recruiter_email: str,
    recruiter_password: str,
    use_postgres: bool = False,
    limit: int = 0,
    apps_per_candidate: int = 3,
    batch_size: int = 20,
    poll_interval: float = 1.5,
) -> dict[str, int]:
    unused_pdfs = discover_unused_real_cvs(real_cv_dir, candidates_spec, limit=limit)
    if not unused_pdfs:
        print("  bulk real CVs: 0 remaining unused PDFs")
        return {"candidates": 0, "cvs": 0, "avatars": 0, "applications": 0, "failedCvs": 0}

    job_catalog = build_published_job_catalog(companies, job_index_map)
    recruiter_token = login(client, recruiter_email, recruiter_password)["accessToken"]
    job_counts: dict[str, int] = {}
    for entry in job_catalog:
        jid = entry["jobId"]
        page_resp = client.json("GET", f"/api/v2/recruiter/applications?jobId={jid}&page=0&size=1", token=recruiter_token)
        if isinstance(page_resp, list):
            job_counts[jid] = len(page_resp)
        else:
            job_counts[jid] = int(page_resp.get("total", page_resp.get("totalElements", 0)))

    total_pdfs = len(unused_pdfs)
    print(f"  bulk real CVs: ingesting {total_pdfs} additional PDFs ({apps_per_candidate} apps/candidate)...")
    stats = {"candidates": 0, "cvs": 0, "avatars": 0, "applications": 0, "failedCvs": 0}
    ready_records: list[dict[str, Any]] = []

    for start in range(0, total_pdfs, batch_size):
        batch_pdfs = unused_pdfs[start : start + batch_size]
        pending_parse: dict[str, dict[str, Any]] = {}

        for offset, pdf_path in enumerate(batch_pdfs):
            seq_idx = start + offset
            identity = generate_bulk_candidate_identity(pdf_path, seq_idx)
            email = identity["email"]
            token = _login_account(client, email, candidate_password, use_postgres=use_postgres)

            existing_profile = get_or_none(client, "/api/v2/candidates/me", token)
            profile_payload: dict[str, Any] = {
                "displayName": identity["fullName"],
                "headline": "Kỹ sư Công nghệ thông tin",
                "bio": "Hồ sơ kỹ thuật từ thư viện CV IT.",
                "locationText": identity["location"],
                "phoneNumber": identity["phone"],
                "contactEmail": email,
                "linkedinUrl": identity["linkedinUrl"],
                "githubUrl": identity["githubUrl"],
                "portfolioUrl": None,
                "visibility": "APPLICATION_ONLY",
                "version": existing_profile["version"] if existing_profile else None,
            }
            if existing_profile and existing_profile.get("avatarUrl"):
                profile_payload["avatarUrl"] = existing_profile["avatarUrl"]
            saved_profile = client.json("PUT", "/api/v2/candidates/me", token=token, payload=profile_payload)
            if not saved_profile.get("avatarUrl"):
                client.multipart_file(
                    f"/api/v2/candidates/me/avatar?version={saved_profile['version']}",
                    f"{identity['key']}-avatar.png",
                    render_avatar_png(identity["avatar"]),
                    "image/png",
                    token,
                )
                stats["avatars"] += 1
                saved_profile = client.json("GET", "/api/v2/candidates/me", token=token)

            cv_title = f"{identity['fullName']} — CV ứng tuyển ({identity['stem']})"
            existing_cvs = client.json("GET", "/api/v2/cvs", token=token)
            cv = next((item for item in existing_cvs if item["title"] == cv_title), None)
            if cv is not None:
                proc_status = cv.get("activeVersion", {}).get("processingStatus")
                if proc_status in {"UPLOADED", "FAILED"}:
                    existing_vid = numeric_id(cv["activeVersion"]["cvVersionId"])
                    if get_or_none(client, f"/api/v2/parsed-cvs/{existing_vid}", token) is None:
                        client.json("DELETE", f"/api/v2/cvs/{cv['cvId']}?version={cv['version']}", token=token)
                        cv = None
            if cv is None:
                cv = client.multipart_pdf("/api/v2/cvs", cv_title, pdf_path.name, pdf_path.read_bytes(), token)
            version_id = numeric_id(cv["activeVersion"]["cvVersionId"])
            pending_parse[identity["key"]] = {
                "identity": identity,
                "email": email,
                "token": token,
                "profile": saved_profile,
                "cv": cv,
                "versionId": version_id,
            }

        def check_parsed(key: str) -> dict[str, Any] | None:
            rec = pending_parse[key]
            parsed = get_or_none(client, f"/api/v2/parsed-cvs/{rec['versionId']}", rec["token"])
            if parsed is not None:
                return {"state": "PARSED", "parsed": parsed}
            current_cv = client.json("GET", f"/api/v2/cvs/{rec['cv']['cvId']}", token=rec["token"])
            if current_cv.get("activeVersion", {}).get("processingStatus") == "FAILED":
                return {"state": "FAILED", "parsed": None}
            return None

        parsed_results = _poll_batch_until(
            f"bulk ParsedCV batch {start // batch_size + 1}",
            list(pending_parse.keys()),
            check_parsed,
            timeout=240,
            stale_timeout=60,
            allow_partial=True,
            poll_interval=poll_interval,
        )

        to_confirm: list[str] = []
        for key, res in parsed_results.items():
            rec = pending_parse[key]
            if res["state"] == "FAILED" or res["parsed"] is None:
                stats["failedCvs"] += 1
                continue
            parsed = res["parsed"]
            payload = parsed.get("payload") or {}
            _, derived_headline, derived_summary = derive_profile_from_parsed_cv(payload, rec["identity"])

            skills_lower = [
                str(s.get("raw") or "").strip().casefold()
                for s in (payload.get("skills") or [])
                if isinstance(s, dict) and s.get("raw")
            ]
            exp_text_lower = " ".join(
                str(e.get("titleRaw") or e.get("titleCanonical") or "")
                for e in (payload.get("experiences") or [])
                if isinstance(e, dict)
            ).casefold()
            role_label = _infer_domain_role(skills_lower, exp_text_lower)
            rec["skillsLower"] = skills_lower
            rec["rawSkills"] = [
                str(s.get("raw") or "").strip()
                for s in (payload.get("skills") or [])
                if isinstance(s, dict) and s.get("raw")
            ][:5]
            rec["roleLabel"] = role_label

            fresh_profile = client.json("GET", "/api/v2/candidates/me", token=rec["token"])
            if fresh_profile.get("headline") != derived_headline or fresh_profile.get("bio") != derived_summary:
                upd_payload = {
                    "displayName": fresh_profile.get("displayName") or rec["identity"]["fullName"],
                    "headline": derived_headline,
                    "bio": derived_summary,
                    "locationText": fresh_profile.get("locationText") or rec["identity"]["location"],
                    "phoneNumber": fresh_profile.get("phoneNumber") or rec["identity"]["phone"],
                    "contactEmail": fresh_profile.get("contactEmail") or rec["email"],
                    "linkedinUrl": fresh_profile.get("linkedinUrl") or rec["identity"]["linkedinUrl"],
                    "githubUrl": fresh_profile.get("githubUrl") or rec["identity"]["githubUrl"],
                    "portfolioUrl": fresh_profile.get("portfolioUrl") or None,
                    "visibility": fresh_profile.get("visibility") or "APPLICATION_ONLY",
                    "version": fresh_profile["version"],
                }
                if fresh_profile.get("avatarUrl"):
                    upd_payload["avatarUrl"] = fresh_profile["avatarUrl"]
                client.json("PUT", "/api/v2/candidates/me", token=rec["token"], payload=upd_payload)

            if parsed.get("status") != "CONFIRMED":
                client.json(
                    "POST",
                    f"/api/v2/parsed-cvs/{rec['versionId']}/confirm",
                    token=rec["token"],
                    payload={"expectedRevisionId": parsed["revisionId"]},
                )
            to_confirm.append(key)

        confirmed_cvs = _poll_batch_until(
            f"bulk CV confirm batch {start // batch_size + 1}",
            to_confirm,
            lambda k: (
                cv_obj
                if (cv_obj := client.json("GET", f"/api/v2/cvs/{pending_parse[k]['cv']['cvId']}", token=pending_parse[k]["token"]))["activeVersion"]["processingStatus"]
                == "CONFIRMED"
                else None
            ),
            timeout=180,
            stale_timeout=60,
            allow_partial=True,
            poll_interval=poll_interval,
        )
        for key, cv_obj in confirmed_cvs.items():
            rec = pending_parse[key]
            rec["cv"] = cv_obj
            ready_records.append(rec)
            stats["candidates"] += 1
            stats["cvs"] += 1
        print(f"    [bulk cvs {min(start + len(batch_pdfs), total_pdfs)}/{total_pdfs}] parsed & confirmed ({len(ready_records)} ready)")

    app_batch_size = max(1, min(batch_size, 25))
    for start in range(0, len(ready_records), app_batch_size):
        batch_recs = ready_records[start : start + app_batch_size]
        recruiter_token = login(client, recruiter_email, recruiter_password)["accessToken"]
        submitted_for_match: dict[str, dict[str, Any]] = {}
        stage_queue: list[tuple[dict[str, Any], dict[str, Any], str, str | None]] = []

        for rec in batch_recs:
            token = _login_account(client, rec["email"], candidate_password, use_postgres=use_postgres)
            rec["token"] = token
            existing_apps = client.json("GET", "/api/v2/candidate/applications", token=token)
            if len(existing_apps) >= apps_per_candidate:
                stats["applications"] += len(existing_apps)
                continue
            existing_job_ids = {str(a["jobId"]) for a in existing_apps}
            needed = apps_per_candidate - len(existing_apps)
            picked_jobs = pick_bulk_jobs_for_candidate(
                rec["identity"]["key"],
                rec["skillsLower"],
                rec["roleLabel"],
                job_catalog,
                job_counts,
                count=needed,
                existing_job_ids=existing_job_ids,
            )
            skills_text = ", ".join(rec["rawSkills"]) or "phát triển phần mềm"
            for job_entry, relevance in picked_jobs:
                jid = job_entry["jobId"]
                key_seed = f"{rec['email']}:{jid}"
                idem = f"bulk-showcase-{uuid5(SHOWCASE_NAMESPACE, key_seed)}"
                cover_letter = (
                    f"Kính gửi {job_entry['companyName']}, tôi mong muốn ứng tuyển vị trí {job_entry['title']}. "
                    f"Với nền tảng về {skills_text}, tôi sẵn sàng đóng góp vào sản phẩm và phối hợp chặt chẽ cùng đội ngũ kỹ thuật."
                )
                app = client.json(
                    "POST",
                    "/api/v2/candidate/applications",
                    token=token,
                    headers={"Idempotency-Key": idem},
                    payload={
                        "jobId": jid,
                        "cvId": str(rec["cv"]["cvId"]),
                        "cvVersionId": str(rec["cv"]["activeVersion"]["cvVersionId"]),
                        "coverLetter": cover_letter,
                        "consentAccepted": True,
                        "policyVersion": "showcase-cv-sharing-v1",
                    },
                )
                target_stage, stage_reason = choose_bulk_stage(rec["identity"]["key"], jid, relevance)
                stage_queue.append((rec, app, target_stage, stage_reason))
                if job_entry["matchingSupported"] and app.get("status") != "WITHDRAWN":
                    submitted_for_match[str(app["applicationId"])] = app
                stats["applications"] += 1

        matched_results: dict[str, Any] = {}
        if submitted_for_match:
            matched_results = _poll_batch_until(
                f"bulk match batch {start // app_batch_size + 1}",
                list(submitted_for_match.keys()),
                lambda aid: get_or_none(client, f"/api/v2/applications/{aid}/match", recruiter_token),
                timeout=300,
                stale_timeout=60,
                allow_partial=True,
                poll_interval=poll_interval,
            )

        for rec, app, target_stage, stage_reason in stage_queue:
            aid = str(app["applicationId"])
            if target_stage == "WITHDRAWN" and aid in submitted_for_match and aid not in matched_results:
                continue
            advance_application_stage(
                client,
                recruiter_token,
                rec["token"],
                app,
                target_stage,
                stage_reason,
                stage_reason if target_stage == "WITHDRAWN" else None,
            )
        print(
            f"    [bulk apps {min(start + len(batch_recs), len(ready_records))}/{len(ready_records)}] "
            f"applications matched & staged (total bulk apps={stats['applications']})"
        )

    return stats


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument(
        "--gateway-url",
        type=gateway_origin,
        default=os.getenv("GATEWAY_URL", "http://127.0.0.1:8080"),
        help="Loopback Gateway/Web origin (use http://127.0.0.1:5173 on Coolify Ubuntu host) or https:// domain",
    )
    parser.add_argument("--mailpit-url", default=os.getenv("MAILPIT_URL", "http://127.0.0.1:8025"))
    parser.add_argument("--postgres-container", help="Name of PostgreSQL container to bootstrap accounts without SMTP")
    parser.add_argument("--auto-postgres", action="store_true", help="Auto-detect the running PostgreSQL container with auth_db")
    parser.add_argument("--grant-admin-email", help="Optional existing active account email to grant SYSTEM_ADMIN")
    parser.add_argument("--reset-passwords", action="store_true", help="Overwrite existing password hashes in auth_db when bootstrapping via PostgreSQL")
    parser.add_argument("--skip-admin", action="store_true", help="Skip admin-only catalog/company approval steps")
    parser.add_argument("--admin-email", default=os.getenv("SHOWCASE_ADMIN_EMAIL", "quantri@smart.local"))
    parser.add_argument("--recruiter-email", default=os.getenv("SHOWCASE_RECRUITER_EMAIL", "tuyendung@smart.local"))
    parser.add_argument("--admin-password-env", default="SHOWCASE_ADMIN_PASSWORD")
    parser.add_argument("--recruiter-password-env", default="SHOWCASE_RECRUITER_PASSWORD")
    parser.add_argument("--candidate-password-env", default="SHOWCASE_CANDIDATE_PASSWORD")
    parser.add_argument("--deadline-days", type=int, choices=range(1, 366), metavar="1..365", default=90)
    parser.add_argument("--draft-only", action="store_true", help="Create company/job drafts without publishing or applying")
    parser.add_argument("--real-cv-dir", type=Path, help="Optional local folder of PII-redacted PDFs matched by realCvFile")
    parser.add_argument("--import-all-real-cvs", action="store_true", help="Import all remaining unused PDFs in --real-cv-dir as distinct candidates & ranked applications")
    parser.add_argument("--bulk-cv-limit", type=int, default=0, help="Optional cap on additional bulk PDFs (0 = all unused)")
    parser.add_argument("--bulk-apps-per-candidate", type=int, choices=range(1, 7), default=3, help="Applications submitted per bulk candidate (1..6)")
    parser.add_argument("--cv-dir", type=Path, help="Local-only QA option: upload up to --max-external-cvs PDFs from folder")
    parser.add_argument("--max-external-cvs", type=int, default=5)
    parser.add_argument("--dry-run", action="store_true", help="Offline fixture validation and summary; zero network/DB calls")
    return parser


def _resolve_password(env_name: str, default_value: str | None, prompt_label: str) -> str:
    if env_name and os.environ.get(env_name):
        return os.environ[env_name]
    if default_value is not None:
        return default_value
    value = getpass.getpass(f"{prompt_label}: ")
    if not value:
        raise ValueError(f"{prompt_label} is required")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        fixture = load_showcase_fixture(args.data)
        companies = fixture["companies"]
        candidates = fixture["candidates"]
        team_spec = fixture.get("companyTeam") or {}
        extra_recruiters = team_spec.get("extraRecruiters", [])
        total_jobs = sum(len(g["jobs"]) for g in companies)
        total_cvs = sum(len(c["cvs"]) for c in candidates)
        total_apps = sum(len(c.get("applications", [])) for c in candidates)

        if args.dry_run:
            active_cnt = sum(1 for g in companies if (g.get("targetStatus") or ("ACTIVE" if g["approve"] else "PENDING")) == "ACTIVE")
            pending_cnt = sum(1 for g in companies if (g.get("targetStatus") or ("ACTIVE" if g["approve"] else "PENDING")) == "PENDING")
            print(
                f"Valid showcase seed: {len(companies)} companies "
                f"({active_cnt} active + {pending_cnt} pending + {len(companies) - active_cnt - pending_cnt} suspended/closed), "
                f"{total_jobs} jobs, {len(fixture['catalog']['extraSkills'])} extra IT skills, "
                f"{len(candidates)} candidates, {total_cvs} PDF CVs, {total_apps} Kanban applications."
            )
            return 0

        if args.real_cv_dir is not None and not args.real_cv_dir.is_dir():
            raise ValueError(f"--real-cv-dir does not exist: {args.real_cv_dir}")
        if args.import_all_real_cvs and args.real_cv_dir is None:
            raise ValueError("--import-all-real-cvs requires --real-cv-dir")

        admin_pwd = _resolve_password(args.admin_password_env, os.getenv("DEMO_ADMIN_PASSWORD", "12345678"), "Admin password")
        recruiter_pwd = _resolve_password(args.recruiter_password_env, os.getenv("DEMO_RECRUITER_PASSWORD", "12345678"), "Recruiter password")
        candidate_pwd = _resolve_password(args.candidate_password_env, os.getenv("DEMO_CANDIDATE_PASSWORD", "12345678"), "Candidate password")

        bulk_accounts: list[tuple[str, str, str]] = []
        if args.import_all_real_cvs and not args.draft_only and args.real_cv_dir is not None:
            bulk_pdfs = discover_unused_real_cvs(args.real_cv_dir, candidates, limit=args.bulk_cv_limit)
            bulk_accounts = [
                (generate_bulk_candidate_identity(pdf_path, idx)["email"], candidate_pwd, "CANDIDATE")
                for idx, pdf_path in enumerate(bulk_pdfs)
            ]

        pg_container = args.postgres_container or (detect_postgres_container() if args.auto_postgres else None)
        if pg_container:
            bootstrap_list: list[tuple[str, str, str]] = [
                (args.recruiter_email, recruiter_pwd, "RECRUITER"),
                *((rec["email"], recruiter_pwd, "RECRUITER") for rec in extra_recruiters),
                *((cand["email"], candidate_pwd, "CANDIDATE") for cand in candidates),
                *bulk_accounts,
            ]
            if not args.skip_admin:
                bootstrap_list.insert(0, (args.admin_email, admin_pwd, "SYSTEM_ADMIN"))
            bootstrap_accounts_via_postgres(
                pg_container,
                bootstrap_list,
                grant_admin_email=args.grant_admin_email,
                reset_passwords=args.reset_passwords,
            )

        client = HttpClient(args.gateway_url, args.mailpit_url)

        admin_token: str | None = None
        cat_lookup: dict[tuple[str, str | None, str], str] | None = None
        if not args.skip_admin:
            admin_session = login(client, args.admin_email, admin_pwd)
            if "SYSTEM_ADMIN" not in admin_session.get("roles", []):
                raise ValueError(f"Account {args.admin_email} does not hold SYSTEM_ADMIN role")
            admin_token = admin_session["accessToken"]
            cat_lookup = seed_categories(client, admin_token, fixture["catalog"])
            seed_skills(client, admin_token, fixture["catalog"]["extraSkills"])
            seed_skill_relations(client, admin_token, fixture["catalog"].get("skillRelations", []))

        recruiter_session = (
            login(client, args.recruiter_email, recruiter_pwd)
            if pg_container
            else ensure_account(client, args.recruiter_email, recruiter_pwd, "RECRUITER")
        )
        recruiter_token = recruiter_session["accessToken"]
        if get_or_none(client, "/api/v2/recruiter/profile", recruiter_token) is None:
            client.json(
                "PUT",
                "/api/v2/recruiter/profile",
                token=recruiter_token,
                payload={
                    "displayName": "Ban Tuyển dụng Doanh nghiệp",
                    "businessTitle": "Head of Talent Acquisition",
                    "businessPhone": "+84900000099",
                    "version": None,
                },
            )

        extra_recruiter_tokens: dict[str, str] = {}
        for rec in extra_recruiters:
            rec_email = rec["email"].strip().casefold()
            rec_sess = (
                login(client, rec_email, recruiter_pwd)
                if pg_container
                else ensure_account(client, rec_email, recruiter_pwd, "RECRUITER")
            )
            rec_tok = rec_sess["accessToken"]
            extra_recruiter_tokens[rec_email] = rec_tok
            if get_or_none(client, "/api/v2/recruiter/profile", rec_tok) is None:
                client.json(
                    "PUT",
                    "/api/v2/recruiter/profile",
                    token=rec_tok,
                    payload={
                        "displayName": rec["displayName"],
                        "businessTitle": rec.get("businessTitle"),
                        "businessPhone": rec.get("businessPhone"),
                        "version": None,
                    },
                )

        job_index_map = seed_companies_and_jobs(
            client,
            recruiter_token,
            admin_token,
            companies,
            cat_lookup,
            deadline_days=args.deadline_days,
            draft_only=args.draft_only,
        )

        if admin_token and not args.draft_only:
            seed_category_lifecycle(client, admin_token, fixture["catalog"].get("categoryReviewActions", []))

        if not args.draft_only:
            candidate_tokens: dict[str, str] = {}
            for cand in candidates:
                email = cand["email"].casefold()
                if pg_container:
                    sess = login(client, email, candidate_pwd)
                elif email.endswith(".local"):
                    sess = ensure_account(client, email, candidate_pwd, "CANDIDATE")
                else:
                    try:
                        sess = login(client, email, candidate_pwd)
                    except ApiFailure as error:
                        if error.status == 401:
                            raise RuntimeError(
                                f"External email {email} requires --auto-postgres / --postgres-container "
                                "or an existing verified account with matching password"
                            ) from error
                        raise
                candidate_tokens[email] = sess["accessToken"]

            stats = seed_candidates_and_applications(
                client,
                candidate_tokens,
                recruiter_token,
                candidates,
                job_index_map,
                real_cv_dir=args.real_cv_dir,
            )
            all_account_tokens = {**extra_recruiter_tokens, **candidate_tokens}
            seed_company_team(
                client,
                recruiter_token,
                companies,
                team_spec,
                all_account_tokens,
                pg_container=pg_container,
            )
            bulk_stats = {"candidates": 0, "cvs": 0, "avatars": 0, "applications": 0, "failedCvs": 0}
            if args.import_all_real_cvs and args.real_cv_dir is not None:
                bulk_stats = seed_bulk_real_cvs(
                    client,
                    real_cv_dir=args.real_cv_dir,
                    candidates_spec=candidates,
                    companies=companies,
                    job_index_map=job_index_map,
                    candidate_password=candidate_pwd,
                    recruiter_email=args.recruiter_email,
                    recruiter_password=recruiter_pwd,
                    use_postgres=bool(pg_container),
                    limit=args.bulk_cv_limit,
                    apps_per_candidate=args.bulk_apps_per_candidate,
                )
                recruiter_token = login(client, args.recruiter_email, recruiter_pwd)["accessToken"]
                if not args.skip_admin:
                    admin_token = login(client, args.admin_email, admin_pwd)["accessToken"]
            if admin_token:
                seed_pending_skill_lifecycle(client, admin_token)
            primary_cand_email = candidates[0]["email"].casefold()
            primary_cand_token = login(client, primary_cand_email, candidate_pwd)["accessToken"] if args.import_all_real_cvs else candidate_tokens[primary_cand_email]
            seed_notification_read_states(client, [primary_cand_token, recruiter_token])
            if args.cv_dir:
                upload_optional_local_cv_dir(client, args.cv_dir, max(1, min(args.max_external_cvs, 30)), primary_cand_token)
            print(
                f"Showcase ready: {len(companies)} companies, {total_jobs} jobs, "
                f"{stats['cvs'] + bulk_stats['cvs']} CVs ({stats['avatars'] + bulk_stats['avatars']} avatars), "
                f"{stats['drafts']} drafts, {stats['applications'] + bulk_stats['applications']} applications."
            )
        else:
            print(f"Showcase drafts ready: {len(companies)} companies, {total_jobs} draft jobs.")
        return 0
    except ApiFailure as error:
        print(
            f"Showcase seed stopped: API HTTP {error.status}. Existing rows are preserved; rerun to resume.",
            file=sys.stderr,
        )
    except (ValueError, KeyError, OSError, RuntimeError, TimeoutError, subprocess.SubprocessError) as error:
        msg = str(error) if isinstance(error, (ValueError, RuntimeError)) else type(error).__name__
        print(f"Showcase seed stopped: {msg}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    raise SystemExit(main())
