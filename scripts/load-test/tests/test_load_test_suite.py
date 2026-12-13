from __future__ import annotations

import csv
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from PIL import Image
import pytest

LOAD_TEST_DIR = Path(__file__).resolve().parent.parent
if str(LOAD_TEST_DIR) not in sys.path:
    sys.path.insert(0, str(LOAD_TEST_DIR))

import collect_docker_stats  # noqa: E402
import generate_fixtures  # noqa: E402
import generate_report  # noqa: E402


def test_docker_stats_parsers_and_summary() -> None:
    assert collect_docker_stats.parse_size_to_mib("512MiB") == 512.0
    assert collect_docker_stats.parse_size_to_mib("1.5GiB") == 1536.0
    assert collect_docker_stats.parse_size_to_mib("1024KiB") == 1.0
    assert collect_docker_stats.parse_percent("18.75%") == 18.75
    assert collect_docker_stats.parse_percent("--") == 0.0

    assert collect_docker_stats.normalize_service_name("datn-gateway-service-1") == "gateway-service"
    assert collect_docker_stats.normalize_service_name("datn-ai-worker-2") == "ai-worker-2"
    assert collect_docker_stats.normalize_service_name("qa-core-service-1") == "core-service"

    sample_line = json.dumps(
        {
            "Name": "datn-ai-worker-1",
            "CPUPerc": "42.50%",
            "MemUsage": "384MiB / 2GiB",
            "MemPerc": "18.75%",
            "PIDs": "14",
        }
    )
    row = collect_docker_stats.parse_docker_stats_line(sample_line, "2026-11-29T15:00:00+00:00")
    assert row["service"] == "ai-worker-1"
    assert row["cpu_pct"] == 42.5
    assert row["mem_used_mib"] == 384.0
    assert row["mem_limit_mib"] == 2048.0
    assert row["pids"] == 14

    summary = collect_docker_stats.summarize_stats(
        [
            row,
            {**row, "cpu_pct": 57.5, "mem_used_mib": 416.0},
        ]
    )
    assert summary["total_rows"] == 2
    assert summary["services"]["ai-worker-1"]["avg_cpu_pct"] == 50.0
    assert summary["services"]["ai-worker-1"]["peak_cpu_pct"] == 57.5
    assert summary["services"]["ai-worker-1"]["peak_mem_mib"] == 416.0


def test_generate_heavy_multi_tier_pdf_fixtures(tmp_path: Path) -> None:
    fixtures_dir = tmp_path / "fixtures"
    manifest = generate_fixtures.generate_all_fixtures(fixtures_dir, force=True)
    by_name = {item["filename"]: item for item in manifest["fixtures"]}

    assert (fixtures_dir / "manifest.json").is_file()
    assert set(by_name.keys()) == {
        "cv-light-text.pdf",
        "cv-heavy-text-2mb.pdf",
        "cv-heavy-text-5mb.pdf",
        "cv-heavy-text-8mb.pdf",
        "cv-scan-ocr-2page.pdf",
    }

    assert by_name["cv-light-text.pdf"]["size_bytes"] >= 2 * 1024
    assert 1.8 * 1024 * 1024 <= by_name["cv-heavy-text-2mb.pdf"]["size_bytes"] <= 3.0 * 1024 * 1024
    assert 4.8 * 1024 * 1024 <= by_name["cv-heavy-text-5mb.pdf"]["size_bytes"] <= 7.0 * 1024 * 1024
    assert 7.8 * 1024 * 1024 <= by_name["cv-heavy-text-8mb.pdf"]["size_bytes"] < 10.0 * 1024 * 1024
    assert by_name["cv-scan-ocr-2page.pdf"]["size_bytes"] >= 50 * 1024

    for fname in by_name:
        raw = (fixtures_dir / fname).read_bytes()
        assert raw.startswith(b"%PDF-1.")

    pypdf = pytest.importorskip("pypdf")
    r_2mb = pypdf.PdfReader(str(fixtures_dir / "cv-heavy-text-2mb.pdf"))
    r_5mb = pypdf.PdfReader(str(fixtures_dir / "cv-heavy-text-5mb.pdf"))
    r_8mb = pypdf.PdfReader(str(fixtures_dir / "cv-heavy-text-8mb.pdf"))
    r_ocr = pypdf.PdfReader(str(fixtures_dir / "cv-scan-ocr-2page.pdf"))

    assert len(r_2mb.pages) == 5
    assert len(r_5mb.pages) == 6
    assert len(r_8mb.pages) == 8
    assert len(r_ocr.pages) == 2

    txt_2mb = "\n".join(p.extract_text() or "" for p in r_2mb.pages)
    txt_5mb = "\n".join(p.extract_text() or "" for p in r_5mb.pages)
    txt_8mb = "\n".join(p.extract_text() or "" for p in r_8mb.pages)
    txt_ocr = "\n".join(p.extract_text() or "" for p in r_ocr.pages).strip()

    assert "Spring Boot" in txt_2mb and "Kafka" in txt_2mb
    assert "Spring Boot" in txt_5mb and "Kafka" in txt_5mb
    assert "Spring Boot" in txt_8mb and "Kafka" in txt_8mb
    assert len(txt_ocr) < 10


def test_k6_loopback_safety_guard(tmp_path: Path) -> None:
    k6_exe = shutil.which("k6")
    assert k6_exe is not None, "k6 must be installed to run load-test suite verification"

    env = os.environ.copy()
    env["LOAD_BASE_URL"] = "https://example.com"
    env["LOAD_PROFILE"] = "smoke"
    env["LOAD_ALLOW_REMOTE_QA"] = "false"
    env["LOAD_SUMMARY_PATH"] = str(tmp_path / "blocked.json")
    env["K6_WEB_DASHBOARD"] = "false"

    proc = subprocess.run(
        [k6_exe, "run", str(LOAD_TEST_DIR / "k6-read-portal.js")],
        capture_output=True,
        text=True,
        env=env,
        check=False,
        timeout=30,
    )
    assert proc.returncode != 0
    combined = proc.stdout + "\n" + proc.stderr
    assert "LOAD_ALLOW_REMOTE_QA" in combined


class _MockGatewayState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.next_id = 9007199254741000
        self.cvs: dict[str, dict[str, Any]] = {
            "9007199254740001": {
                "cvId": "9007199254740001",
                "version": 1,
                "activeVersion": {
                    "cvVersionId": "9007199254740101",
                    "processingStatus": "CONFIRMED",
                },
            }
        }
        self.parsed_cvs: dict[str, dict[str, Any]] = {}
        self.ready_at: dict[str, float] = {}
        self.uploaded_consents: list[str] = []
        self.uploaded_sizes: list[int] = []

    def next_bigint(self) -> str:
        with self.lock:
            self.next_id += 1
            return str(self.next_id)


class _QuietThreadingHTTPServer(ThreadingHTTPServer):
    def handle_error(self, request: Any, client_address: Any) -> None:
        _exc_type, exc, _tb = sys.exc_info()
        if isinstance(exc, (ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def _make_handler(state: _MockGatewayState):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, status: int, payload: Any) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_body(self) -> bytes:
            length = int(self.headers.get("Content-Length") or "0")
            return self.rfile.read(length) if length > 0 else b""

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path == "/api/v2/public/jobs/discovery":
                self._send_json(
                    200,
                    {
                        "locations": ["Hà Nội", "TP. Hồ Chí Minh"],
                        "categories": [
                            {"industryId": "1", "specializationId": "10", "name": "Backend", "jobCount": 5}
                        ],
                    },
                )
                return

            if path == "/api/v2/public/jobs":
                job_id = qs.get("jobId", [""])[0]
                items = [
                    {
                        "jobId": job_id or "9007199254742001",
                        "companyId": "9007199254743001",
                        "jobVersionId": "9007199254742101",
                        "title": "Backend Engineer (Java/Kafka)",
                        "matchingSupported": True,
                    }
                ]
                self._send_json(200, {"items": items, "total": 1, "page": 0, "size": 12})
                return

            if path == "/api/v2/public/job-categories":
                self._send_json(200, [{"id": "1", "name": "Công nghệ thông tin"}])
                return

            if path == "/api/v2/public/companies":
                self._send_json(200, [{"companyId": "9007199254743001", "name": "Mock Tech VN"}])
                return

            if re.match(r"^/api/v2/public/companies/\d+$", path):
                comp_id = path.rsplit("/", 1)[-1]
                self._send_json(200, {"companyId": comp_id, "name": "Mock Tech VN"})
                return

            if path == "/api/v2/auth/me":
                self._send_json(200, {"userId": "9007199254740099", "email": "qa@smart.local", "roles": ["CANDIDATE"]})
                return

            if path == "/api/v2/auth/sessions":
                self._send_json(200, [{"sessionId": "1", "deviceName": "k6"}])
                return

            if path == "/.well-known/jwks.json":
                self._send_json(200, {"keys": []})
                return

            if path == "/api/v2/notifications":
                self._send_json(200, {"items": [], "total": 0, "page": 0, "size": 10})
                return

            if path == "/api/v2/cvs":
                now = time.monotonic()
                with state.lock:
                    cvs_list = []
                    for cv in state.cvs.values():
                        ver_id = cv["activeVersion"]["cvVersionId"]
                        status = cv["activeVersion"]["processingStatus"]
                        if status == "PROCESSING" and now >= state.ready_at.get(ver_id, 0.0):
                            cv["activeVersion"]["processingStatus"] = "PARSED"
                        cvs_list.append(cv)
                self._send_json(200, cvs_list)
                return

            m_cv = re.match(r"^/api/v2/cvs/(\d+)$", path)
            if m_cv:
                cv_id = m_cv.group(1)
                with state.lock:
                    cv = state.cvs.get(cv_id)
                if cv is None:
                    self._send_json(404, {"code": "NOT_FOUND"})
                else:
                    self._send_json(200, cv)
                return

            m_parsed = re.match(r"^/api/v2/parsed-cvs/(\d+)$", path)
            if m_parsed:
                ver_id = m_parsed.group(1)
                with state.lock:
                    parsed_cv = state.parsed_cvs.get(ver_id)
                    ready_ts = state.ready_at.get(ver_id, 0.0)
                if parsed_cv is None or time.monotonic() < ready_ts:
                    self._send_json(404, {"code": "PARSED_CV_NOT_READY"})
                else:
                    self._send_json(200, parsed_cv)
                return

            self._send_json(404, {"code": "UNKNOWN_ROUTE", "path": path})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            path = parsed.path
            raw_body = self._read_body()

            if path == "/api/v2/auth/login":
                self._send_json(200, {"accessToken": "mock-jwt-token-for-k6"})
                return

            if path == "/api/v2/matching-requests/preview":
                req = json.loads(raw_body.decode("utf-8"))
                self._send_json(
                    200,
                    {
                        "status": "COMPLETED",
                        "finalScore": 84.5,
                        "cvVersionId": str(req["cvVersionId"]),
                        "jobVersionId": str(req["jobVersionId"]),
                        "algorithmVersion": "baseline-v7",
                    },
                )
                return

            if path == "/api/v2/cvs":
                consent_match = re.search(
                    rb'name="externalAiConsent"\r\n\r\n([^\r\n]+)', raw_body
                )
                title_match = re.search(
                    rb'name="title"\r\n\r\n([^\r\n]+)', raw_body
                )
                consent_val = consent_match.group(1).decode("utf-8") if consent_match else "missing"
                title_val = title_match.group(1).decode("utf-8", errors="replace") if title_match else "Mock CV"
                with state.lock:
                    state.uploaded_consents.append(consent_val)
                    state.uploaded_sizes.append(len(raw_body))
                assert b"%PDF-1." in raw_body
                cv_id = state.next_bigint()
                cv_ver_id = state.next_bigint()
                rev_id = state.next_bigint()
                cv_obj = {
                    "cvId": cv_id,
                    "title": title_val,
                    "version": 1,
                    "activeVersion": {
                        "cvVersionId": cv_ver_id,
                        "processingStatus": "PROCESSING",
                    },
                }
                with state.lock:
                    state.cvs[cv_id] = cv_obj
                    state.parsed_cvs[cv_ver_id] = {
                        "revisionId": rev_id,
                        "cvVersionId": cv_ver_id,
                        "revisionNumber": 1,
                        "sourceHash": "abc123",
                    }
                    state.ready_at[cv_ver_id] = time.monotonic() + 1.0
                self._send_json(201, cv_obj)
                return

            m_confirm = re.match(r"^/api/v2/parsed-cvs/(\d+)/confirm$", path)
            if m_confirm:
                ver_id = m_confirm.group(1)
                with state.lock:
                    parsed_cv = state.parsed_cvs.get(ver_id)
                    for cv in state.cvs.values():
                        if cv["activeVersion"]["cvVersionId"] == ver_id:
                            cv["activeVersion"]["processingStatus"] = "CONFIRMED"
                            cv["version"] += 1
                if parsed_cv is None:
                    self._send_json(404, {"code": "NOT_FOUND"})
                else:
                    self._send_json(200, parsed_cv)
                return

            self._send_json(404, {"code": "UNKNOWN_ROUTE", "path": path})

        def do_DELETE(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            m_cv = re.match(r"^/api/v2/cvs/(\d+)$", parsed.path)
            if m_cv:
                cv_id = m_cv.group(1)
                with state.lock:
                    state.cvs.pop(cv_id, None)
                self._send_json(200, {"status": "DELETED"})
                return
            self._send_json(404, {"code": "NOT_FOUND"})

    return Handler


def test_k6_multi_plan_heavy_pdfs_isolation_and_all_7_charts(tmp_path: Path) -> None:
    k6_exe = shutil.which("k6")
    assert k6_exe is not None, "k6 must be installed to run load-test suite verification"

    fixtures_dir = tmp_path / "fixtures"
    generate_fixtures.generate_all_fixtures(fixtures_dir, force=True)
    fixtures_posix = fixtures_dir.resolve().as_posix()

    state = _MockGatewayState()
    server = _QuietThreadingHTTPServer(("127.0.0.1", 0), _make_handler(state))
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        base_url = f"http://127.0.0.1:{port}"

        # 1. Read portal smoke
        read_summary = tmp_path / "summary-read.json"
        read_ndjson = tmp_path / "raw-read.ndjson"
        read_html = tmp_path / "k6-dashboard-read.html"
        env_read = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "smoke",
            "LOAD_PLAN": "smoke",
            "LOAD_SMOKE_VUS": "2",
            "LOAD_SMOKE_DURATION": "3s",
            "LOAD_THINK_SECONDS": "0.02",
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(read_summary),
            "K6_WEB_DASHBOARD": "true",
            "K6_WEB_DASHBOARD_PERIOD": "1s",
            "K6_WEB_DASHBOARD_PORT": "-1",
            "K6_WEB_DASHBOARD_EXPORT": read_html.as_posix(),
        }
        proc_read = subprocess.run(
            [k6_exe, "run", "--out", f"json={read_ndjson}", str(LOAD_TEST_DIR / "k6-read-portal.js")],
            capture_output=True,
            text=True,
            env=env_read,
            check=False,
            timeout=60,
        )
        assert proc_read.returncode == 0, f"k6 read failed:\n{proc_read.stdout}\n{proc_read.stderr}"
        assert read_html.is_file()
        assert "<html" in read_html.read_text(encoding="utf-8", errors="ignore").lower()

        # 2. Kafka burst with heavy 2MB + 5.5MB PDFs (4 iterations covering light, 2mb, 5mb)
        burst_summary = tmp_path / "summary-burst.json"
        burst_ndjson = tmp_path / "raw-burst.ndjson"
        burst_html = tmp_path / "k6-dashboard-burst.html"
        env_burst = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "standard",
            "LOAD_PLAN": "kafka-burst",
            "LOAD_BURST_VUS": "2",
            "LOAD_BURST_COUNT": "4",
            "LOAD_POLL_INTERVAL_MS": "50",
            "LOAD_FIXTURES_DIR": fixtures_posix,
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(burst_summary),
            "K6_WEB_DASHBOARD": "true",
            "K6_WEB_DASHBOARD_PERIOD": "1s",
            "K6_WEB_DASHBOARD_PORT": "-1",
            "K6_WEB_DASHBOARD_EXPORT": burst_html.as_posix(),
        }
        proc_burst = subprocess.run(
            [k6_exe, "run", "--out", f"json={burst_ndjson}", str(LOAD_TEST_DIR / "k6-async-kafka.js")],
            capture_output=True,
            text=True,
            env=env_burst,
            check=False,
            timeout=90,
        )
        assert proc_burst.returncode == 0, f"k6 burst failed:\n{proc_burst.stdout}\n{proc_burst.stderr}"
        assert burst_summary.is_file()
        assert any(sz >= int(1.8 * 1024 * 1024) for sz in state.uploaded_sizes)
        assert any(sz >= int(4.8 * 1024 * 1024) for sz in state.uploaded_sizes)

        # 3. OCR heavy scale run (simulating worker comparison)
        ocr_summary = tmp_path / "summary-ocr.json"
        ocr_ndjson = tmp_path / "raw-ocr.ndjson"
        env_ocr = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "standard",
            "LOAD_PLAN": "ocr-heavy-scale",
            "LOAD_OCR_VUS": "2",
            "LOAD_OCR_COUNT": "2",
            "LOAD_WORKER_LABEL": "2 Workers",
            "LOAD_POLL_INTERVAL_MS": "50",
            "LOAD_FIXTURES_DIR": fixtures_posix,
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(ocr_summary),
            "K6_WEB_DASHBOARD": "false",
        }
        proc_ocr = subprocess.run(
            [k6_exe, "run", "--out", f"json={ocr_ndjson}", str(LOAD_TEST_DIR / "k6-async-kafka.js")],
            capture_output=True,
            text=True,
            env=env_ocr,
            check=False,
            timeout=90,
        )
        assert proc_ocr.returncode == 0, f"k6 ocr failed:\n{proc_ocr.stdout}\n{proc_ocr.stderr}"
        ocr_data = json.loads(ocr_summary.read_text(encoding="utf-8"))
        assert ocr_data["meta"]["workerLabel"] == "2 Workers"
        assert "cv_parse_ocr_ms" in ocr_data["metrics"]

        # Combine tier metrics into one synthetic summary covering all 4 tiers for chart-05 verification
        merged_async_summary = tmp_path / "summary-async-merged.json"
        burst_data = json.loads(burst_summary.read_text(encoding="utf-8"))
        burst_data["metrics"]["cv_upload_ocr_ms"] = ocr_data["metrics"]["cv_upload_ocr_ms"]
        burst_data["metrics"]["cv_parse_ocr_ms"] = ocr_data["metrics"]["cv_parse_ocr_ms"]
        merged_async_summary.write_text(json.dumps(burst_data), encoding="utf-8")

        # 4. Mixed isolation smoke run
        mixed_summary = tmp_path / "summary-mixed.json"
        mixed_ndjson = tmp_path / "raw-mixed.ndjson"
        env_mixed = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "smoke",
            "LOAD_PLAN": "smoke",
            "LOAD_SMOKE_VUS": "2",
            "LOAD_SMOKE_DURATION": "4s",
            "LOAD_THINK_SECONDS": "0.05",
            "LOAD_POLL_INTERVAL_MS": "50",
            "LOAD_FIXTURES_DIR": fixtures_posix,
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(mixed_summary),
            "K6_WEB_DASHBOARD": "false",
        }
        proc_mixed = subprocess.run(
            [k6_exe, "run", "--out", f"json={mixed_ndjson}", str(LOAD_TEST_DIR / "k6-mixed-isolation.js")],
            capture_output=True,
            text=True,
            env=env_mixed,
            check=False,
            timeout=90,
        )
        assert proc_mixed.returncode == 0, f"k6 mixed failed:\n{proc_mixed.stdout}\n{proc_mixed.stderr}"
        assert mixed_summary.is_file()
        assert mixed_ndjson.is_file()

        # Verify all uploads from read/burst/ocr/mixed used externalAiConsent=false and were cleaned up
        assert len(state.uploaded_consents) == 7
        assert all(c == "false" for c in state.uploaded_consents)
        assert list(state.cvs.keys()) == ["9007199254740001"]

        # 5. Open-model High-RPS 4-service stress smoke
        rps_summary = tmp_path / "summary-rps.json"
        rps_ndjson = tmp_path / "raw-rps.ndjson"
        env_rps = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "smoke",
            "LOAD_PLAN": "smoke",
            "LOAD_STRESS_LOGIN": "true",
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(rps_summary),
            "K6_WEB_DASHBOARD": "false",
        }
        proc_rps = subprocess.run(
            [k6_exe, "run", "--out", f"json={rps_ndjson}", str(LOAD_TEST_DIR / "k6-rps-stress.js")],
            capture_output=True,
            text=True,
            env=env_rps,
            check=False,
            timeout=60,
        )
        assert proc_rps.returncode == 0, f"k6 rps stress failed:\n{proc_rps.stdout}\n{proc_rps.stderr}"
        rps_data = json.loads(rps_summary.read_text(encoding="utf-8"))
        assert rps_data["metrics"]["http_req_failed"]["values"]["rate"] == 0.0
        assert "svc_core_public_ms" in rps_data["metrics"]
        assert "svc_auth_service_ms" in rps_data["metrics"]
        assert "svc_ai_preview_ms" in rps_data["metrics"]

        # 6. Non-blocking Kafka Firehose smoke (all 5 tiers including 8.5 MiB + drain + cleanup)
        fh_summary = tmp_path / "summary-firehose.json"
        fh_ndjson = tmp_path / "raw-firehose.ndjson"
        env_fh = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "smoke",
            "LOAD_PLAN": "smoke",
            "LOAD_FIREHOSE_COUNT": "5",
            "LOAD_DRAIN_POLL_MS": "100",
            "LOAD_FIXTURES_DIR": fixtures_posix,
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(fh_summary),
            "K6_WEB_DASHBOARD": "false",
        }
        proc_fh = subprocess.run(
            [k6_exe, "run", "--out", f"json={fh_ndjson}", str(LOAD_TEST_DIR / "k6-kafka-firehose.js")],
            capture_output=True,
            text=True,
            env=env_fh,
            check=False,
            timeout=90,
        )
        assert proc_fh.returncode == 0, f"k6 firehose failed:\n{proc_fh.stdout}\n{proc_fh.stderr}"
        fh_data = json.loads(fh_summary.read_text(encoding="utf-8"))
        assert fh_data["metrics"]["firehose_uploaded_cvs"]["values"]["count"] == 5
        assert fh_data["metrics"]["firehose_drained_cvs"]["values"]["value"] == 5
        assert fh_data["metrics"]["firehose_failed_cvs"]["values"]["value"] == 0
        assert any(sz >= int(7.8 * 1024 * 1024) for sz in state.uploaded_sizes)
        assert len(state.uploaded_consents) == 12
        assert all(c == "false" for c in state.uploaded_consents)
        assert list(state.cvs.keys()) == ["9007199254740001"]

        # 7. Capacity staircase smoke (p99 + capacity-smoke + chart-09)
        cap_summary = tmp_path / "summary-capacity.json"
        cap_ndjson = tmp_path / "raw-capacity.ndjson"
        env_cap = {
            **os.environ,
            "LOAD_BASE_URL": base_url,
            "LOAD_PROFILE": "smoke",
            "LOAD_PLAN": "capacity-smoke",
            "LOAD_CANDIDATE_EMAIL": "qa@smart.local",
            "LOAD_CANDIDATE_PASSWORD": "mock-password",
            "LOAD_SUMMARY_PATH": str(cap_summary),
            "K6_WEB_DASHBOARD": "false",
        }
        proc_cap = subprocess.run(
            [
                k6_exe,
                "run",
                "--summary-trend-stats",
                "min,avg,med,p(90),p(95),p(99),max",
                "--out",
                f"json={cap_ndjson}",
                str(LOAD_TEST_DIR / "k6-rps-stress.js"),
            ],
            capture_output=True,
            text=True,
            env=env_cap,
            check=False,
            timeout=60,
        )
        assert proc_cap.returncode == 0, f"k6 capacity smoke failed:\n{proc_cap.stdout}\n{proc_cap.stderr}"
        cap_data = json.loads(cap_summary.read_text(encoding="utf-8"))
        assert "p(99)" in cap_data["metrics"]["http_req_duration"]["values"]

        # Create 3 worker scaling summaries (1W, 2W, 3W) for chart-06
        w1 = tmp_path / "w1.json"
        w3 = tmp_path / "w3.json"
        w1_data = json.loads(json.dumps(ocr_data))
        w1_data["meta"]["throughputCvPerMin"] = 18.0
        w3_data = json.loads(json.dumps(ocr_data))
        w3_data["meta"]["throughputCvPerMin"] = 48.0
        w1.write_text(json.dumps(w1_data), encoding="utf-8")
        w3.write_text(json.dumps(w3_data), encoding="utf-8")

        # Write Docker stats CSV fixture for chart-04
        docker_csv = tmp_path / "docker-stats.csv"
        with docker_csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=collect_docker_stats.CSV_COLUMNS)
            writer.writeheader()
            for tick, cpu_base in enumerate((12.0, 28.5, 19.0)):
                ts = f"2026-11-29T15:00:0{tick * 2}+00:00"
                for svc, mem in (("gateway-service", 240.0), ("core-service", 480.0), ("ai-worker-1", 390.0)):
                    writer.writerow(
                        {
                            "timestamp": ts,
                            "container": f"datn-{svc}-1",
                            "service": svc,
                            "cpu_pct": cpu_base,
                            "mem_used_mib": mem + tick * 5.0,
                            "mem_limit_mib": 2048.0,
                            "mem_pct": 20.0,
                            "pids": 16,
                        }
                    )

        report_out = tmp_path / "report-out"
        proc_report = subprocess.run(
            [
                sys.executable,
                str(LOAD_TEST_DIR / "generate_report.py"),
                "--read-summary",
                str(read_summary),
                "--read-ndjson",
                str(read_ndjson),
                "--async-summary",
                str(merged_async_summary),
                "--async-ndjson",
                str(burst_ndjson),
                "--mixed-summary",
                str(mixed_summary),
                "--mixed-ndjson",
                str(mixed_ndjson),
                "--rps-summary",
                str(rps_summary),
                "--rps-ndjson",
                str(rps_ndjson),
                "--firehose-summary",
                str(fh_summary),
                "--capacity-summary",
                str(cap_summary),
                "--capacity-ndjson",
                str(cap_ndjson),
                "--docker-stats-csv",
                str(docker_csv),
                "--worker-compare",
                f"1 Worker={w1}",
                "--worker-compare",
                f"2 Workers={ocr_summary}",
                "--worker-compare",
                f"3 Workers={w3}",
                "--output-dir",
                str(report_out),
                "--environment-label",
                "Offline Mock HTTP Server",
                "--bucket-seconds",
                "1",
                "--is-mock",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert proc_report.returncode == 0, f"generate_report failed:\n{proc_report.stderr}"

        expected_charts = [
            "chart-01-read-latency-by-endpoint.png",
            "chart-02-read-throughput-timeline.png",
            "chart-03-async-kafka-pipeline.png",
            "chart-04-docker-resources.png",
            "chart-05-pdf-tier-latency.png",
            "chart-06-worker-scaling.png",
            "chart-07-microservices-isolation.png",
            "chart-08-rps-breakpoint-by-service.png",
            "chart-09-capacity-breaking-point.png",
        ]
        for chart_name in expected_charts:
            chart_path = report_out / chart_name
            assert chart_path.is_file(), f"Missing chart {chart_name}"
            with Image.open(chart_path) as img:
                assert img.format == "PNG"
                assert img.width >= 800
                assert img.height >= 400

        md_path = report_out / "report-3.7.5.md"
        assert md_path.is_file()
        md_text = md_path.read_text(encoding="utf-8")
        assert "MÔ PHỎNG OFFLINE (MOCK)" in md_text
        assert "## 1. Kịch bản 1" in md_text
        assert "## 2. Kịch bản 2" in md_text
        assert "### 2b. Phân tích độ trễ theo kích cỡ & loại file PDF" in md_text
        assert "## 3. So sánh mở rộng ngang AI Worker (NFR-025)" in md_text
        assert "## 4. Đánh giá cô lập tải Microservices" in md_text
        assert "## 4b. Kiểm thử sức chịu tải Open-Model đa Microservice" in md_text
        assert "## 4c. Kafka Firehose — Bơm dồn cục & Xả hàng đợi" in md_text
        assert "## 4d. Giới hạn chịu tải tối đa & Điểm gãy tải" in md_text
        assert "## 5. Tài nguyên container Docker" in md_text
    finally:
        server.shutdown()
        server.server_close()


def test_ndjson_aggregation_empty_raises_nothing_and_buckets_cleanly(tmp_path: Path) -> None:
    ndjson = tmp_path / "sample.ndjson"
    ndjson.write_text(
        "\n".join(
            [
                json.dumps({"type": "Metric", "metric": "http_reqs", "data": {}}),
                json.dumps(
                    {
                        "type": "Point",
                        "metric": "http_reqs",
                        "data": {"time": "2026-11-29T15:00:00Z", "value": 1},
                    }
                ),
                json.dumps(
                    {
                        "type": "Point",
                        "metric": "http_req_duration",
                        "data": {"time": "2026-11-29T15:00:01Z", "value": 45.2},
                    }
                ),
                json.dumps(
                    {
                        "type": "Point",
                        "metric": "vus",
                        "data": {"time": "2026-11-29T15:00:06Z", "value": 10},
                    }
                ),
            ]
        ),
        encoding="utf-8",
    )
    buckets = generate_report.aggregate_k6_ndjson(ndjson, bucket_seconds=5)
    assert len(buckets) == 2
    assert buckets[0]["elapsed_s"] == 0
    assert buckets[0]["reqs"] == 1
    assert buckets[0]["p50_ms"] == 45.2
    assert buckets[1]["elapsed_s"] == 5
    assert buckets[1]["vus"] == 10.0


@pytest.mark.parametrize("bad_size", ["", "invalid", "10XB"])
def test_parse_size_rejects_invalid(bad_size: str) -> None:
    with pytest.raises(ValueError):
        collect_docker_stats.parse_size_to_mib(bad_size)


def test_capacity_breaking_point_analysis() -> None:
    buckets = [
        {"elapsed_s": 0, "rps": 100.0, "p50_ms": 15.0, "p95_ms": 40.0, "p99_ms": 60.0, "error_rate": 0.0},
        {"elapsed_s": 10, "rps": 450.0, "p50_ms": 45.0, "p95_ms": 280.0, "p99_ms": 410.0, "error_rate": 0.002},
        {"elapsed_s": 20, "rps": 820.0, "p50_ms": 180.0, "p95_ms": 890.0, "p99_ms": 1200.0, "error_rate": 0.005},
        {"elapsed_s": 30, "rps": 980.0, "p50_ms": 600.0, "p95_ms": 2100.0, "p99_ms": 2900.0, "error_rate": 0.02},
        {"elapsed_s": 40, "rps": 910.0, "p50_ms": 1200.0, "p95_ms": 3800.0, "p99_ms": 4900.0, "error_rate": 0.08},
    ]
    res = generate_report.analyze_capacity_buckets(buckets)
    assert res["max_sustainable_rps"]["rps"] == 820.0
    assert res["peak_rps"]["rps"] == 980.0
    assert res["breaking_point"]["rps"] == 910.0
    assert res["breaking_point"]["elapsed_s"] == 40
    assert "tỷ lệ lỗi" in res["breaking_point"]["reason"]

    clean_res = generate_report.analyze_capacity_buckets(buckets[:3])
    assert clean_res["max_sustainable_rps"]["rps"] == 820.0
    assert clean_res["breaking_point"] is None
