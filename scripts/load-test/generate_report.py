#!/usr/bin/env python3
"""Generate Vietnamese PNG charts and Markdown section 3.7.5 tables from k6 & Docker stats outputs."""

from __future__ import annotations

import argparse
import csv
import json
import math
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

plt.rcParams["font.family"] = "DejaVu Sans"
plt.rcParams["axes.edgecolor"] = "#CBD5E1"
plt.rcParams["axes.linewidth"] = 0.8

ENDPOINT_LABELS: list[tuple[str, str]] = [
    ("ep_public_discovery_ms", "Khám phá bộ lọc\n(/discovery)"),
    ("ep_public_jobs_search_ms", "Tìm kiếm việc làm\n(/public/jobs)"),
    ("ep_public_job_detail_ms", "Chi tiết tin tuyển\n(?jobId=...)"),
    ("ep_public_categories_ms", "Danh mục ngành\n(/job-categories)"),
    ("ep_public_companies_ms", "Doanh nghiệp\n(/public/companies)"),
    ("ep_matching_preview_ms", "Xem trước đối sánh\n(/matching/preview)"),
]

ASYNC_STAGE_LABELS: list[tuple[str, str, float | None]] = [
    ("cv_upload_api_ms", "Upload CV API\n(NFR-001 ≤ 2000ms)", 2000.0),
    ("cv_async_parse_ms", "Phân tích CV qua Kafka\n(NFR-002 ≤ 30000ms)", 30000.0),
    ("cv_confirm_sync_ms", "Xác nhận CV -> Core\n(Đồng bộ sự kiện)", None),
    ("matching_preview_ms", "Matching Preview\n(NFR-003 ≤ 1000ms)", 1000.0),
    ("application_async_match_ms", "Ứng tuyển -> Điểm AI\n(Kafka Matching)", None),
]

PDF_TIER_SPECS: list[tuple[str, str, str, str]] = [
    ("light", "PDF Text nhẹ\n(~4 KB)", "cv_upload_light_ms", "cv_parse_light_ms"),
    ("2mb", "PDF Text + ảnh\n(~2.1 MB)", "cv_upload_2mb_ms", "cv_parse_2mb_ms"),
    ("5mb", "PDF Text + ảnh\n(~5.5 MB)", "cv_upload_5mb_ms", "cv_parse_5mb_ms"),
    ("8mb", "PDF Text + ảnh\n(~8.5 MB)", "cv_upload_8mb_ms", "cv_parse_8mb_ms"),
    ("ocr", "PDF Scan OCR\n(2 trang ảnh)", "cv_upload_ocr_ms", "cv_parse_ocr_ms"),
]

FIREHOSE_TIER_SPECS: list[tuple[str, str, str]] = [
    ("light", "PDF Text nhẹ\n(~4 KB)", "firehose_upload_light_ms"),
    ("2mb", "PDF Text + ảnh\n(~2.1 MB)", "firehose_upload_2mb_ms"),
    ("5mb", "PDF Text + ảnh\n(~5.5 MB)", "firehose_upload_5mb_ms"),
    ("8mb", "PDF Text + ảnh\n(~8.5 MB)", "firehose_upload_8mb_ms"),
    ("ocr", "PDF Scan OCR\n(2 trang ảnh)", "firehose_upload_ocr_ms"),
]

RPS_SERVICE_LABELS: list[tuple[str, str]] = [
    ("svc_core_public_ms", "Core Public\n(Tìm việc/CT)"),
    ("svc_core_auth_ms", "Core Auth\n(CV/Thông báo)"),
    ("svc_auth_service_ms", "Auth Service\n(Phiên/JWKS)"),
    ("svc_auth_login_ms", "Auth Login\n(BCrypt)"),
    ("svc_ai_preview_ms", "AI API\n(Preview Match)"),
]


def load_k6_summary(path: Path | str) -> dict[str, Any]:
    """Load a structured summary JSON produced by k6 handleSummary()."""
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 2)


def _parse_iso_ts(raw: str) -> float:
    normalized = raw.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    return datetime.fromisoformat(normalized).timestamp()


def aggregate_k6_ndjson(path: Path | str, bucket_seconds: int = 5) -> list[dict[str, Any]]:
    """Stream k6 `--out json=...` NDJSON into time buckets with RPS, VUs, p50/p95, and error rate."""
    bucket_sec = max(1, int(bucket_seconds))
    start_ts: float | None = None
    raw_buckets: dict[int, dict[str, Any]] = defaultdict(
        lambda: {"reqs": 0, "failed": 0, "durations": [], "vus": []}
    )

    with Path(path).open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            event = json.loads(stripped)
            if event.get("type") != "Point":
                continue
            metric = event.get("metric")
            if metric not in {"http_reqs", "http_req_duration", "http_req_failed", "vus"}:
                continue
            data = event.get("data") or {}
            time_str = data.get("time")
            if not time_str:
                continue
            ts = _parse_iso_ts(str(time_str))
            if start_ts is None:
                start_ts = ts
            bucket_idx = max(0, int((ts - start_ts) // bucket_sec))
            val = float(data.get("value", 0.0))
            bucket = raw_buckets[bucket_idx]
            if metric == "http_reqs":
                bucket["reqs"] += int(val)
            elif metric == "http_req_failed":
                if val >= 1.0:
                    bucket["failed"] += 1
            elif metric == "http_req_duration":
                bucket["durations"].append(val)
            elif metric == "vus":
                bucket["vus"].append(val)

    result: list[dict[str, Any]] = []
    for idx in sorted(raw_buckets):
        b = raw_buckets[idx]
        reqs = b["reqs"]
        durations = b["durations"]
        vus = b["vus"]
        result.append(
            {
                "elapsed_s": idx * bucket_sec,
                "rps": round(reqs / bucket_sec, 2),
                "reqs": reqs,
                "error_rate": round(b["failed"] / reqs, 4) if reqs > 0 else 0.0,
                "p50_ms": _percentile(durations, 50.0),
                "p95_ms": _percentile(durations, 95.0),
                "p99_ms": _percentile(durations, 99.0),
                "vus": round(max(vus), 1) if vus else 0.0,
            }
        )
    return result


def aggregate_mixed_ndjson(path: Path | str, bucket_seconds: int = 5) -> list[dict[str, Any]]:
    """Aggregate mixed-isolation NDJSON into portal-read vs heavy-AI buckets."""
    bucket_sec = max(1, int(bucket_seconds))
    start_ts: float | None = None
    raw_buckets: dict[int, dict[str, Any]] = defaultdict(
        lambda: {
            "portal_reqs": 0,
            "portal_fail": 0,
            "portal_lat": [],
            "ai_upload": [],
            "ai_parse": [],
        }
    )

    with Path(path).open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            event = json.loads(stripped)
            if event.get("type") != "Point":
                continue
            metric = event.get("metric")
            if metric not in {
                "http_reqs",
                "isolation_portal_read_ms",
                "isolation_portal_fail",
                "isolation_ai_upload_ms",
                "isolation_ai_parse_ms",
            }:
                continue
            data = event.get("data") or {}
            time_str = data.get("time")
            if not time_str:
                continue
            ts = _parse_iso_ts(str(time_str))
            if start_ts is None:
                start_ts = ts
            bucket_idx = max(0, int((ts - start_ts) // bucket_sec))
            val = float(data.get("value", 0.0))
            tags = data.get("tags") or {}
            b = raw_buckets[bucket_idx]

            if metric == "http_reqs" and tags.get("workload") == "portal_read":
                b["portal_reqs"] += int(val)
            elif metric == "isolation_portal_read_ms":
                b["portal_lat"].append(val)
            elif metric == "isolation_portal_fail" and val >= 1.0:
                b["portal_fail"] += 1
            elif metric == "isolation_ai_upload_ms":
                b["ai_upload"].append(val)
            elif metric == "isolation_ai_parse_ms":
                b["ai_parse"].append(val)

    result: list[dict[str, Any]] = []
    for idx in sorted(raw_buckets):
        b = raw_buckets[idx]
        p_count = max(b["portal_reqs"], len(b["portal_lat"]))
        result.append(
            {
                "elapsed_s": idx * bucket_sec,
                "portal_rps": round(b["portal_reqs"] / bucket_sec, 2),
                "portal_p50_ms": _percentile(b["portal_lat"], 50.0),
                "portal_p95_ms": _percentile(b["portal_lat"], 95.0),
                "portal_error_rate": round(b["portal_fail"] / p_count, 4) if p_count > 0 else 0.0,
                "ai_upload_p95_ms": _percentile(b["ai_upload"], 95.0),
                "ai_parse_p95_ms": _percentile(b["ai_parse"], 95.0),
                "ai_samples": len(b["ai_upload"]) + len(b["ai_parse"]),
            }
        )
    return result


def count_ndjson_metric_points(path: Path | str) -> dict[str, int]:
    """Count emitted k6 Point records per metric name from an NDJSON stream."""
    counts: dict[str, int] = defaultdict(int)
    with Path(path).open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            event = json.loads(stripped)
            if event.get("type") == "Point" and event.get("metric"):
                counts[str(event["metric"])] += 1
    return dict(counts)


def _metric_values(summary: dict[str, Any], metric_name: str) -> dict[str, Any]:
    metrics = summary.get("metrics") or {}
    entry = metrics.get(metric_name) or {}
    return entry.get("values") or {}


def render_read_latency_chart(summary: dict[str, Any], out_png: Path) -> Path | None:
    """Render grouped bar chart (p50 / p95 / max ms) for portal read & preview endpoints."""
    labels: list[str] = []
    p50_vals: list[float] = []
    p95_vals: list[float] = []
    max_vals: list[float] = []

    for key, label in ENDPOINT_LABELS:
        vals = _metric_values(summary, key)
        if not vals:
            continue
        labels.append(label)
        p50_vals.append(float(vals.get("med", 0.0)))
        p95_vals.append(float(vals.get("p(95)", 0.0)))
        max_vals.append(float(vals.get("max", 0.0)))

    if not labels:
        return None

    x = list(range(len(labels)))
    width = 0.25

    fig, ax = plt.subplots(figsize=(10.5, 5.4), dpi=150)
    b1 = ax.bar([i - width for i in x], p50_vals, width=width, label="p50 (Trung vị)", color="#2563EB")
    b2 = ax.bar(x, p95_vals, width=width, label="p95", color="#0EA5E9")
    b3 = ax.bar([i + width for i in x], max_vals, width=width, label="Max", color="#F59E0B")

    ax.axhline(1000.0, color="#DC2626", linestyle="--", linewidth=1.1, label="Ngưỡng tham chiếu NFR-003 (1.000 ms)")
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=8.5)
    ax.set_ylabel("Thời gian phản hồi (ms)", fontsize=10)
    ax.set_title("Độ trễ các API đọc & xem trước đối sánh dưới tải đồng thời", fontsize=12, fontweight="bold", pad=12)
    ax.grid(axis="y", linestyle=":", alpha=0.6)
    ax.legend(loc="upper left", fontsize=8.5, frameon=True)

    for bars in (b1, b2, b3):
        for bar in bars:
            h = bar.get_height()
            if h > 0:
                ax.annotate(
                    f"{h:.0f}",
                    xy=(bar.get_x() + bar.get_width() / 2, h),
                    xytext=(0, 3),
                    textcoords="offset points",
                    ha="center",
                    va="bottom",
                    fontsize=7,
                )

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def render_throughput_timeline_chart(buckets: list[dict[str, Any]], out_png: Path) -> Path | None:
    """Render 2-panel timeline chart of RPS/VUs and p50/p95 response times."""
    if not buckets:
        return None

    xs = [b["elapsed_s"] for b in buckets]
    rps = [b["rps"] for b in buckets]
    vus = [b["vus"] for b in buckets]
    p50 = [b["p50_ms"] for b in buckets]
    p95 = [b["p95_ms"] for b in buckets]

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10.5, 6.4), dpi=150, sharex=True)

    l1 = ax1.plot(xs, rps, marker="o", markersize=3.5, color="#2563EB", linewidth=2, label="Thông lượng (req/s)")
    ax1.set_ylabel("Thông lượng (req/s)", color="#2563EB", fontsize=9.5)
    ax1.grid(True, linestyle=":", alpha=0.6)
    ax1.set_title("Diễn biến thông lượng, số người dùng ảo (VU) và độ trễ theo thời gian", fontsize=12, fontweight="bold", pad=10)

    ax1_r = ax1.twinx()
    l2 = ax1_r.step(xs, vus, where="post", color="#16A34A", linestyle="--", linewidth=1.6, label="Người dùng ảo (VUs)")
    ax1_r.set_ylabel("Số VUs đồng thời", color="#16A34A", fontsize=9.5)

    lines = l1 + l2
    ax1.legend(lines, [ln.get_label() for ln in lines], loc="upper left", fontsize=8.5, frameon=True)

    ax2.plot(xs, p50, marker="s", markersize=3.5, color="#0EA5E9", linewidth=1.8, label="Độ trễ p50 (ms)")
    ax2.plot(xs, p95, marker="^", markersize=4, color="#EF4444", linewidth=1.8, label="Độ trễ p95 (ms)")
    ax2.set_xlabel("Thời gian chạy kiểm thử (giây)", fontsize=9.5)
    ax2.set_ylabel("Độ trễ (ms)", fontsize=9.5)
    ax2.grid(True, linestyle=":", alpha=0.6)
    ax2.legend(loc="upper left", fontsize=8.5, frameon=True)

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def render_async_pipeline_chart(summary: dict[str, Any], out_png: Path) -> Path | None:
    """Render grouped bar chart for async Kafka upload/parse/confirm/matching stages."""
    labels: list[str] = []
    p50_vals: list[float] = []
    p95_vals: list[float] = []
    max_vals: list[float] = []

    for key, label, _threshold in ASYNC_STAGE_LABELS:
        vals = _metric_values(summary, key)
        if not vals:
            continue
        labels.append(label)
        p50_vals.append(float(vals.get("med", 0.0)))
        p95_vals.append(float(vals.get("p(95)", 0.0)))
        max_vals.append(float(vals.get("max", 0.0)))

    if not labels:
        return None

    x = list(range(len(labels)))
    width = 0.25

    fig, ax = plt.subplots(figsize=(10.5, 5.4), dpi=150)
    b1 = ax.bar([i - width for i in x], p50_vals, width=width, label="p50 (Trung vị)", color="#059669")
    b2 = ax.bar(x, p95_vals, width=width, label="p95", color="#10B981")
    b3 = ax.bar([i + width for i in x], max_vals, width=width, label="Max", color="#F97316")

    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=8.5)
    ax.set_ylabel("Thời gian xử lý (ms)", fontsize=10)
    ax.set_title("Thời gian các công đoạn xử lý bất đồng bộ qua Kafka & AI Worker", fontsize=12, fontweight="bold", pad=12)
    ax.grid(axis="y", linestyle=":", alpha=0.6)
    ax.legend(loc="upper left", fontsize=8.5, frameon=True)

    for bars in (b1, b2, b3):
        for bar in bars:
            h = bar.get_height()
            if h > 0:
                ax.annotate(
                    f"{h:.0f}",
                    xy=(bar.get_x() + bar.get_width() / 2, h),
                    xytext=(0, 3),
                    textcoords="offset points",
                    ha="center",
                    va="bottom",
                    fontsize=7,
                )

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def render_pdf_tier_chart(async_summary: dict[str, Any], out_png: Path) -> Path | None:
    """Compare Upload API latency vs Async Kafka Parse latency across PDF weight/OCR tiers."""
    tier_labels: list[str] = []
    up_p50: list[float] = []
    up_p95: list[float] = []
    parse_p50: list[float] = []
    parse_p95: list[float] = []

    for _tier, label, up_key, parse_key in PDF_TIER_SPECS:
        up_vals = _metric_values(async_summary, up_key)
        p_vals = _metric_values(async_summary, parse_key)
        if not up_vals and not p_vals:
            continue
        tier_labels.append(label)
        up_p50.append(float(up_vals.get("med", 0.0)))
        up_p95.append(float(up_vals.get("p(95)", 0.0)))
        parse_p50.append(float(p_vals.get("med", 0.0)))
        parse_p95.append(float(p_vals.get("p(95)", 0.0)))

    if not tier_labels:
        return None

    x = list(range(len(tier_labels)))
    width = 0.32

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 5.2), dpi=150)

    b1 = ax1.bar([i - width / 2 for i in x], up_p50, width=width, label="p50", color="#2563EB")
    b2 = ax1.bar([i + width / 2 for i in x], up_p95, width=width, label="p95", color="#0EA5E9")
    ax1.axhline(2000.0, color="#DC2626", linestyle="--", linewidth=1.0, label="Ngưỡng NFR-001 (2.000 ms)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(tier_labels, fontsize=8.5)
    ax1.set_ylabel("Thời gian phản hồi API (ms)", fontsize=9.5)
    ax1.set_title("Upload API (Gateway -> Core -> MinIO)", fontsize=10.5, fontweight="bold")
    ax1.grid(axis="y", linestyle=":", alpha=0.6)
    ax1.legend(loc="upper left", fontsize=8)

    b3 = ax2.bar([i - width / 2 for i in x], parse_p50, width=width, label="p50", color="#059669")
    b4 = ax2.bar([i + width / 2 for i in x], parse_p95, width=width, label="p95", color="#F97316")
    ax2.set_xticks(x)
    ax2.set_xticklabels(tier_labels, fontsize=8.5)
    ax2.set_ylabel("Thời gian hoàn tất bất đồng bộ (ms)", fontsize=9.5)
    ax2.set_title("Xử lý Kafka + AI Worker (Text vs OCR)", fontsize=10.5, fontweight="bold")
    ax2.grid(axis="y", linestyle=":", alpha=0.6)
    ax2.legend(loc="upper left", fontsize=8)

    for ax_cur, bars_group in ((ax1, (b1, b2)), (ax2, (b3, b4))):
        for bars in bars_group:
            for bar in bars:
                h = bar.get_height()
                if h > 0:
                    ax_cur.annotate(
                        f"{h:.0f}",
                        xy=(bar.get_x() + bar.get_width() / 2, h),
                        xytext=(0, 3),
                        textcoords="offset points",
                        ha="center",
                        va="bottom",
                        fontsize=7,
                    )

    fig.suptitle("Ảnh hưởng kích thước & định dạng PDF tới API Upload và AI Worker", fontsize=12, fontweight="bold")
    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def _extract_worker_metrics(label: str, summary: dict[str, Any]) -> dict[str, Any]:
    dur_ms = float(summary.get("testRunDurationMs") or 0.0)
    parsed_cnt = float(_metric_values(summary, "cv_parsed_total").get("count", 0.0))
    meta_tp = (summary.get("meta") or {}).get("throughputCvPerMin")
    if isinstance(meta_tp, (int, float)) and meta_tp > 0:
        tp = float(meta_tp)
    elif dur_ms > 0 and parsed_cnt > 0:
        tp = round((parsed_cnt / (dur_ms / 1000.0)) * 60.0, 2)
    else:
        tp = 0.0

    parse_vals = _metric_values(summary, "cv_async_parse_ms")
    return {
        "label": label,
        "parsed_count": int(parsed_cnt),
        "duration_s": round(dur_ms / 1000.0, 2),
        "throughput_cv_per_min": round(tp, 2),
        "parse_p50_s": round(float(parse_vals.get("med", 0.0)) / 1000.0, 2),
        "parse_p95_s": round(float(parse_vals.get("p(95)", 0.0)) / 1000.0, 2),
    }


def render_worker_scaling_chart(
    worker_items: list[tuple[str, dict[str, Any]]],
    out_png: Path,
) -> tuple[Path | None, list[dict[str, Any]]]:
    """Render horizontal AI Worker scaling chart (Throughput CV/min + Parse p50/p95 s)."""
    if not worker_items:
        return None, []

    rows = [_extract_worker_metrics(lbl, summ) for lbl, summ in worker_items]
    base_tp = rows[0]["throughput_cv_per_min"] if rows[0]["throughput_cv_per_min"] > 0 else 1.0
    for r in rows:
        r["speedup"] = round(r["throughput_cv_per_min"] / base_tp, 2) if r["throughput_cv_per_min"] > 0 else 0.0

    labels = [r["label"] for r in rows]
    tps = [r["throughput_cv_per_min"] for r in rows]
    p50s = [r["parse_p50_s"] for r in rows]
    p95s = [r["parse_p95_s"] for r in rows]

    x = list(range(len(labels)))
    width = 0.34

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.2, 5.0), dpi=150)

    bars_tp = ax1.bar(x, tps, width=0.5, color=["#64748B", "#2563EB", "#059669", "#0EA5E9"][: len(x)])
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=9.5)
    ax1.set_ylabel("Thông lượng (CV / phút)", fontsize=9.5)
    ax1.set_title("Thông lượng xử lý khi mở rộng ngang AI Worker", fontsize=10.5, fontweight="bold")
    ax1.grid(axis="y", linestyle=":", alpha=0.6)
    for bar, row in zip(bars_tp, rows, strict=False):
        h = bar.get_height()
        ax1.annotate(
            f"{h:.1f} CV/p\n({row['speedup']:.2f}x)",
            xy=(bar.get_x() + bar.get_width() / 2, h),
            xytext=(0, 4),
            textcoords="offset points",
            ha="center",
            va="bottom",
            fontsize=8,
            fontweight="bold",
        )

    b1 = ax2.bar([i - width / 2 for i in x], p50s, width=width, label="p50 (giây)", color="#0EA5E9")
    b2 = ax2.bar([i + width / 2 for i in x], p95s, width=width, label="p95 (giây)", color="#F97316")
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=9.5)
    ax2.set_ylabel("Thời gian xử lý mỗi CV (giây)", fontsize=9.5)
    ax2.set_title("Độ trễ hàng đợi & xử lý (p50 / p95)", fontsize=10.5, fontweight="bold")
    ax2.grid(axis="y", linestyle=":", alpha=0.6)
    ax2.legend(loc="upper right", fontsize=8.5)
    for bars in (b1, b2):
        for bar in bars:
            h = bar.get_height()
            if h > 0:
                ax2.annotate(
                    f"{h:.2f}s",
                    xy=(bar.get_x() + bar.get_width() / 2, h),
                    xytext=(0, 3),
                    textcoords="offset points",
                    ha="center",
                    va="bottom",
                    fontsize=7.5,
                )

    fig.suptitle("Hiệu quả mở rộng ngang AI Worker qua Kafka Consumer Group (NFR-025)", fontsize=12, fontweight="bold")
    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png, rows


def render_mixed_isolation_chart(
    buckets: list[dict[str, Any]],
    storm_start_s: float,
    storm_end_s: float,
    out_png: Path,
) -> Path | None:
    """Render 2-panel timeline proving portal read isolation during a heavy AI/OCR storm."""
    if not buckets:
        return None

    xs = [b["elapsed_s"] for b in buckets]
    p_rps = [b["portal_rps"] for b in buckets]
    p_p95 = [b["portal_p95_ms"] for b in buckets]
    ai_up = [b["ai_upload_p95_ms"] for b in buckets]
    ai_parse = [b["ai_parse_p95_ms"] for b in buckets]

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10.8, 6.6), dpi=150, sharex=True)

    ax1.axvspan(
        storm_start_s,
        storm_end_s,
        alpha=0.16,
        color="#F97316",
        label="Bão tải nặng AI/OCR (2–5.5 MB + Scan)",
    )
    ax1.plot(xs, p_rps, marker="o", markersize=3.5, color="#2563EB", linewidth=1.8, label="Portal RPS (req/s)")
    ax1.set_ylabel("Portal RPS (req/s)", color="#2563EB", fontsize=9.5)
    ax1.grid(True, linestyle=":", alpha=0.6)
    ax1.set_title("Cô lập tải Microservices: Portal đọc đồng thời bão tải nặng AI/OCR", fontsize=12, fontweight="bold", pad=10)

    ax1_r = ax1.twinx()
    ax1_r.plot(xs, p_p95, marker="^", markersize=3.5, color="#DC2626", linewidth=1.6, label="Portal Read p95 (ms)")
    ax1_r.set_ylabel("Portal Read p95 (ms)", color="#DC2626", fontsize=9.5)

    handles1, labels1 = ax1.get_legend_handles_labels()
    handles2, labels2 = ax1_r.get_legend_handles_labels()
    ax1.legend(handles1 + handles2, labels1 + labels2, loc="upper left", fontsize=8, frameon=True)

    ax2.axvspan(storm_start_s, storm_end_s, alpha=0.16, color="#F97316")
    ax2.plot(xs, ai_up, marker="s", markersize=3.5, color="#059669", linewidth=1.8, label="Upload API p95 (ms)")
    ax2.plot(xs, ai_parse, marker="D", markersize=3.5, color="#7C3AED", linewidth=1.8, label="Kafka + AI Parse p95 (ms)")
    ax2.set_xlabel("Thời gian chạy kiểm thử (giây)", fontsize=9.5)
    ax2.set_ylabel("Độ trễ luồng AI (ms)", fontsize=9.5)
    ax2.grid(True, linestyle=":", alpha=0.6)
    ax2.legend(loc="upper left", fontsize=8.5, frameon=True)

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def load_docker_stats_csv(csv_path: Path | str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with Path(csv_path).open("r", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            rows.append(
                {
                    "timestamp": row["timestamp"],
                    "container": row["container"],
                    "service": row["service"],
                    "cpu_pct": float(row["cpu_pct"]),
                    "mem_used_mib": float(row["mem_used_mib"]),
                    "mem_limit_mib": float(row["mem_limit_mib"]),
                    "mem_pct": float(row["mem_pct"]),
                    "pids": int(row["pids"]),
                }
            )
    return rows


def render_docker_resources_chart(csv_path: Path | str, out_png: Path) -> Path | None:
    """Render 2-panel CPU (%) and RAM (MiB) timeline per container service."""
    rows = load_docker_stats_csv(csv_path)
    if not rows:
        return None

    t0 = _parse_iso_ts(rows[0]["timestamp"])
    by_service: dict[str, list[tuple[float, float, float]]] = defaultdict(list)
    for r in rows:
        elapsed = max(0.0, _parse_iso_ts(r["timestamp"]) - t0)
        by_service[r["service"]].append((elapsed, r["cpu_pct"], r["mem_used_mib"]))

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10.5, 6.8), dpi=150, sharex=True)
    for service in sorted(by_service):
        pts = sorted(by_service[service], key=lambda item: item[0])
        xs = [p[0] for p in pts]
        cpus = [p[1] for p in pts]
        mems = [p[2] for p in pts]
        ax1.plot(xs, cpus, marker=".", linewidth=1.6, label=service)
        ax2.plot(xs, mems, marker=".", linewidth=1.6, label=service)

    ax1.set_title("Mức tiêu thụ CPU và RAM của các container trong lúc chịu tải", fontsize=12, fontweight="bold", pad=10)
    ax1.set_ylabel("CPU (%)", fontsize=9.5)
    ax1.grid(True, linestyle=":", alpha=0.6)
    ax1.legend(loc="upper right", ncol=2, fontsize=7.5, frameon=True)

    ax2.set_xlabel("Thời gian thu thập (giây)", fontsize=9.5)
    ax2.set_ylabel("RAM đang dùng (MiB)", fontsize=9.5)
    ax2.grid(True, linestyle=":", alpha=0.6)

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def render_rps_breakpoint_chart(
    rps_summary: dict[str, Any],
    rps_buckets: list[dict[str, Any]],
    out_png: Path,
) -> Path | None:
    """Render 2-panel open-model high-RPS stress chart (timeline + per-microservice latency)."""
    svc_labels: list[str] = []
    svc_p50: list[float] = []
    svc_p95: list[float] = []
    svc_max: list[float] = []
    for key, label in RPS_SERVICE_LABELS:
        vals = _metric_values(rps_summary, key)
        if not vals:
            continue
        svc_labels.append(label)
        svc_p50.append(float(vals.get("med", 0.0)))
        svc_p95.append(float(vals.get("p(95)", 0.0)))
        svc_max.append(float(vals.get("max", 0.0)))

    if not rps_buckets and not svc_labels:
        return None

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(11.0, 7.2), dpi=150)

    if rps_buckets:
        xs = [b["elapsed_s"] for b in rps_buckets]
        rps = [b["rps"] for b in rps_buckets]
        p95 = [b["p95_ms"] for b in rps_buckets]
        ax1.plot(xs, rps, marker="o", markersize=3.5, color="#2563EB", linewidth=1.9, label="Thông lượng thực đạt (req/s)")
        ax1.set_xlabel("Thời gian chạy kiểm thử (giây)", fontsize=9)
        ax1.set_ylabel("Thông lượng (req/s)", color="#2563EB", fontsize=9.5)
        ax1.grid(True, linestyle=":", alpha=0.6)
        ax1.set_title("Đường cong bão hòa tải Open-Model (RPS & p95 theo thời gian)", fontsize=11, fontweight="bold")

        ax1_r = ax1.twinx()
        ax1_r.plot(xs, p95, marker="^", markersize=3.5, color="#DC2626", linewidth=1.6, label="Độ trễ p95 (ms)")
        ax1_r.set_ylabel("Độ trễ p95 (ms)", color="#DC2626", fontsize=9.5)
        h1, l1 = ax1.get_legend_handles_labels()
        h2, l2 = ax1_r.get_legend_handles_labels()
        ax1.legend(h1 + h2, l1 + l2, loc="upper left", fontsize=8, frameon=True)
    else:
        ax1.set_visible(False)

    if svc_labels:
        x = list(range(len(svc_labels)))
        width = 0.25
        b1 = ax2.bar([i - width for i in x], svc_p50, width=width, label="p50", color="#2563EB")
        b2 = ax2.bar(x, svc_p95, width=width, label="p95", color="#0EA5E9")
        b3 = ax2.bar([i + width for i in x], svc_max, width=width, label="Max", color="#F59E0B")
        ax2.set_xticks(x)
        ax2.set_xticklabels(svc_labels, fontsize=8.8)
        ax2.set_ylabel("Thời gian phản hồi (ms)", fontsize=9.5)
        ax2.set_title("Độ trễ theo từng Microservice dưới áp lực RPS cao", fontsize=11, fontweight="bold")
        ax2.grid(axis="y", linestyle=":", alpha=0.6)
        ax2.legend(loc="upper left", fontsize=8.5, frameon=True)
        for bars in (b1, b2, b3):
            for bar in bars:
                h = bar.get_height()
                if h > 0:
                    ax2.annotate(
                        f"{h:.0f}",
                        xy=(bar.get_x() + bar.get_width() / 2, h),
                        xytext=(0, 3),
                        textcoords="offset points",
                        ha="center",
                        va="bottom",
                        fontsize=7,
                    )

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def analyze_capacity_buckets(
    buckets: list[dict[str, Any]],
    *,
    sla_p95_ms: float = 1000.0,
    sla_err_rate: float = 0.01,
    break_p95_ms: float = 3000.0,
    break_err_rate: float = 0.05,
) -> dict[str, Any]:
    """Identify max sustainable RPS (meeting SLA), peak RPS, and breaking point from staircase buckets."""
    if not buckets:
        return {
            "peak_rps": None,
            "max_sustainable_rps": None,
            "breaking_point": None,
            "overall_max_p95_ms": 0.0,
            "overall_max_p99_ms": 0.0,
            "overall_max_error_rate": 0.0,
        }

    peak_bucket = max(buckets, key=lambda b: (b["rps"], -b["elapsed_s"]))
    sustainable_candidates = [
        b for b in buckets if b["error_rate"] < sla_err_rate and b["p95_ms"] <= sla_p95_ms
    ]
    max_sustainable = (
        max(sustainable_candidates, key=lambda b: (b["rps"], -b["elapsed_s"]))
        if sustainable_candidates
        else None
    )

    breaking_point: dict[str, Any] | None = None
    for b in buckets:
        if b["error_rate"] >= break_err_rate or b["p95_ms"] >= break_p95_ms:
            reasons: list[str] = []
            if b["error_rate"] >= break_err_rate:
                reasons.append(f"tỷ lệ lỗi {b['error_rate'] * 100:.1f}% >= {break_err_rate * 100:.0f}%")
            if b["p95_ms"] >= break_p95_ms:
                reasons.append(f"p95 {b['p95_ms']:.0f} ms >= {break_p95_ms:.0f} ms")
            breaking_point = {
                "elapsed_s": b["elapsed_s"],
                "rps": b["rps"],
                "p95_ms": b["p95_ms"],
                "p99_ms": b.get("p99_ms", 0.0),
                "error_rate": b["error_rate"],
                "reason": ", ".join(reasons),
            }
            break

    return {
        "peak_rps": {
            "elapsed_s": peak_bucket["elapsed_s"],
            "rps": peak_bucket["rps"],
            "p95_ms": peak_bucket["p95_ms"],
            "p99_ms": peak_bucket.get("p99_ms", 0.0),
            "error_rate": peak_bucket["error_rate"],
        },
        "max_sustainable_rps": (
            {
                "elapsed_s": max_sustainable["elapsed_s"],
                "rps": max_sustainable["rps"],
                "p95_ms": max_sustainable["p95_ms"],
                "p99_ms": max_sustainable.get("p99_ms", 0.0),
                "error_rate": max_sustainable["error_rate"],
            }
            if max_sustainable
            else None
        ),
        "breaking_point": breaking_point,
        "overall_max_p95_ms": max(float(b["p95_ms"]) for b in buckets),
        "overall_max_p99_ms": max(float(b.get("p99_ms", 0.0)) for b in buckets),
        "overall_max_error_rate": max(float(b["error_rate"]) for b in buckets),
    }


def render_capacity_breaking_point_chart(
    buckets: list[dict[str, Any]],
    analysis: dict[str, Any],
    out_png: Path,
) -> Path | None:
    """Render 2-panel Capacity & Breaking-Point staircase chart (RPS + Errors, p50/p95/p99 Cliff)."""
    if not buckets:
        return None

    xs = [b["elapsed_s"] for b in buckets]
    rps = [b["rps"] for b in buckets]
    err_pct = [round(b["error_rate"] * 100.0, 2) for b in buckets]
    p50 = [b["p50_ms"] for b in buckets]
    p95 = [b["p95_ms"] for b in buckets]
    p99 = [b.get("p99_ms", b["p95_ms"]) for b in buckets]

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(11.2, 7.2), dpi=150, sharex=True)

    ax1.plot(xs, rps, marker="o", markersize=3.5, color="#2563EB", linewidth=2.0, label="Thông lượng thực đạt (req/s)")
    ax1.set_ylabel("Thông lượng (req/s)", color="#2563EB", fontsize=9.5)
    ax1.grid(True, linestyle=":", alpha=0.6)
    ax1.set_title("Đo giới hạn chịu tải tối đa & Điểm gãy tải (Capacity / Breaking-Point)", fontsize=12, fontweight="bold", pad=10)

    ax1_r = ax1.twinx()
    ax1_r.plot(xs, err_pct, marker="x", markersize=4, color="#DC2626", linestyle="-", linewidth=1.4, label="Tỷ lệ lỗi HTTP (%)")
    ax1_r.set_ylabel("Tỷ lệ lỗi (%)", color="#DC2626", fontsize=9.5)
    ax1_r.set_ylim(0, max(5.0, max(err_pct) * 1.25 if err_pct else 5.0))

    sustained = analysis.get("max_sustainable_rps")
    if sustained:
        ax1.axvline(
            sustained["elapsed_s"],
            color="#059669",
            linestyle="--",
            linewidth=1.5,
            label=f"Tải bền vững tối đa: {sustained['rps']} req/s",
        )
    brk = analysis.get("breaking_point")
    if brk:
        ax1.axvline(
            brk["elapsed_s"],
            color="#B91C1C",
            linestyle="-.",
            linewidth=1.6,
            label=f"Điểm gãy tải: {brk['rps']} req/s",
        )

    h1, l1 = ax1.get_legend_handles_labels()
    h2, l2 = ax1_r.get_legend_handles_labels()
    ax1.legend(h1 + h2, l1 + l2, loc="upper left", fontsize=8, frameon=True)

    ax2.plot(xs, p50, marker="s", markersize=3, color="#0EA5E9", linewidth=1.6, label="Độ trễ p50 (ms)")
    ax2.plot(xs, p95, marker="^", markersize=3.5, color="#F59E0B", linewidth=1.8, label="Độ trễ p95 (ms)")
    ax2.plot(xs, p99, marker="D", markersize=3, color="#7C3AED", linewidth=1.6, label="Độ trễ p99 (ms)")
    ax2.axhline(1000.0, color="#059669", linestyle="--", linewidth=1.1, label="Ngưỡng SLA p95 (1.000 ms)")
    ax2.axhline(3000.0, color="#DC2626", linestyle=":", linewidth=1.1, label="Ngưỡng sụp tải p95 (3.000 ms)")
    ax2.set_xlabel("Thời gian chạy kiểm thử bậc thang (giây)", fontsize=9.5)
    ax2.set_ylabel("Độ trễ (ms)", fontsize=9.5)
    ax2.grid(True, linestyle=":", alpha=0.6)
    ax2.legend(loc="upper left", fontsize=8, frameon=True, ncol=2)

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, format="png")
    plt.close(fig)
    return out_png


def write_markdown_report(
    out_path: Path,
    *,
    environment_label: str,
    is_mock: bool,
    read_summary: dict[str, Any] | None,
    async_summary: dict[str, Any] | None,
    docker_rows: list[dict[str, Any]],
    chart_names: list[str],
    read_counts: dict[str, int] | None = None,
    async_counts: dict[str, int] | None = None,
    worker_rows: list[dict[str, Any]] | None = None,
    mixed_summary: dict[str, Any] | None = None,
    mixed_buckets: list[dict[str, Any]] | None = None,
    rps_summary: dict[str, Any] | None = None,
    rps_counts: dict[str, int] | None = None,
    firehose_summary: dict[str, Any] | None = None,
    capacity_summary: dict[str, Any] | None = None,
    capacity_analysis: dict[str, Any] | None = None,
    capacity_counts: dict[str, int] | None = None,
) -> Path:
    lines: list[str] = [
        "# Báo cáo kết quả kiểm thử tải (Mục 3.7.5)",
        "",
        f"- **Môi trường kiểm thử:** {environment_label}",
        f"- **Chế độ dữ liệu:** {'MÔ PHỎNG OFFLINE (MOCK) — chỉ dùng để kiểm tra kịch bản, không phải số liệu sản phẩm thật' if is_mock else 'Chạy thực tế trên hệ thống QA cô lập'}",
        f"- **Thời điểm tổng hợp:** {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
        "",
    ]

    if is_mock:
        lines.extend(
            [
                "> **Cảnh báo:** Báo cáo này được sinh từ lượt chạy kiểm tra kịch bản với HTTP mock server nội bộ (`--is-mock`), **không** dùng làm số liệu đánh giá năng lực hệ thống thật trong Chương 3.7.5.",
                "",
            ]
        )

    if read_summary:
        reqs = _metric_values(read_summary, "http_reqs")
        fail = _metric_values(read_summary, "http_req_failed")
        dur = _metric_values(read_summary, "http_req_duration")
        vus = _metric_values(read_summary, "vus_max")
        lines.extend(
            [
                "## 1. Kịch bản 1 — Tải đọc đồng bộ & Xem trước đối sánh",
                "",
                f"- **Profile:** `{read_summary.get('profile')}` | **VU tối đa:** {vus.get('max', vus.get('value', 'N/A'))} | **Tổng request:** {reqs.get('count', 0)} | **Thông lượng TB:** {reqs.get('rate', 0)} req/s | **Tỷ lệ lỗi HTTP:** {fail.get('rate', 0):.4f}",
                f"- **Độ trễ HTTP tổng quát:** avg = {dur.get('avg', 0)} ms, p50 = {dur.get('med', 0)} ms, p95 = {dur.get('p(95)', 0)} ms, max = {dur.get('max', 0)} ms",
                "",
                "| Nhóm API | Số mẫu | p50 (ms) | p95 (ms) | Max (ms) |",
                "| --- | ---: | ---: | ---: | ---: |",
            ]
        )
        for key, label in ENDPOINT_LABELS:
            vals = _metric_values(read_summary, key)
            if vals:
                clean_label = label.replace("\n", " ")
                sample_count = (read_counts or {}).get(key, vals.get("count", "-"))
                lines.append(
                    f"| {clean_label} | {sample_count} | {vals.get('med', 0)} | {vals.get('p(95)', 0)} | {vals.get('max', 0)} |"
                )
        lines.append("")

    if async_summary:
        parse_ok = _metric_values(async_summary, "cv_parse_success")
        meta = async_summary.get("meta") or {}
        lines.extend(
            [
                "## 2. Kịch bản 2 — Tải xử lý bất đồng bộ qua Kafka & AI Worker",
                "",
                f"- **Kế hoạch / Profile:** `{meta.get('plan', async_summary.get('profile'))}` | **Tỷ lệ phân tích CV thành công:** {parse_ok.get('rate', 0):.4f} ({parse_ok.get('passes', 0)}/{parse_ok.get('passes', 0) + parse_ok.get('fails', 0)}) | **Thông lượng:** {meta.get('throughputCvPerMin', 0)} CV/phút",
                "",
                "| Công đoạn | Số mẫu | p50 (ms) | p95 (ms) | Max (ms) | Ngưỡng NFR |",
                "| --- | ---: | ---: | ---: | ---: | --- |",
            ]
        )
        for key, label, threshold in ASYNC_STAGE_LABELS:
            vals = _metric_values(async_summary, key)
            if vals:
                clean_label = label.replace("\n", " ")
                sample_count = (async_counts or {}).get(key, vals.get("count", "-"))
                if threshold is None:
                    nfr_note = "Theo dõi"
                else:
                    p95_val = float(vals.get("p(95)", 0.0))
                    nfr_note = f"{'Đạt' if p95_val <= threshold else 'Vượt'} (≤ {threshold:.0f} ms)"
                lines.append(
                    f"| {clean_label} | {sample_count} | {vals.get('med', 0)} | {vals.get('p(95)', 0)} | {vals.get('max', 0)} | {nfr_note} |"
                )
        lines.append("")

        tier_lines: list[str] = []
        for _tier, label, up_key, parse_key in PDF_TIER_SPECS:
            up_vals = _metric_values(async_summary, up_key)
            p_vals = _metric_values(async_summary, parse_key)
            if not up_vals and not p_vals:
                continue
            sample_count = (async_counts or {}).get(up_key, "-")
            tier_lines.append(
                f"| {label.replace(chr(10), ' ')} | {sample_count} | {up_vals.get('med', '-')} | {up_vals.get('p(95)', '-')} | {p_vals.get('med', '-')} | {p_vals.get('p(95)', '-')} |"
            )
        if tier_lines:
            lines.extend(
                [
                    "### 2b. Phân tích độ trễ theo kích cỡ & loại file PDF",
                    "",
                    "| Loại PDF | Số mẫu | Upload p50 (ms) | Upload p95 (ms) | Parse p50 (ms) | Parse p95 (ms) |",
                    "| --- | ---: | ---: | ---: | ---: | ---: |",
                    *tier_lines,
                    "",
                ]
            )

    if worker_rows:
        lines.extend(
            [
                "## 3. So sánh mở rộng ngang AI Worker (NFR-025)",
                "",
                "| Cấu hình Worker | Số CV hoàn tất | Thời gian (s) | Thông lượng (CV/phút) | Tăng tốc | Parse p50 (s) | Parse p95 (s) |",
                "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for row in worker_rows:
            lines.append(
                f"| {row['label']} | {row['parsed_count']} | {row['duration_s']} | {row['throughput_cv_per_min']} | {row['speedup']}x | {row['parse_p50_s']} | {row['parse_p95_s']} |"
            )
        lines.append("")

    if mixed_summary or mixed_buckets:
        lines.extend(["## 4. Đánh giá cô lập tải Microservices (mixed-isolation — NFR-010)", ""])
        if mixed_summary:
            p_read = _metric_values(mixed_summary, "isolation_portal_read_ms")
            p_fail = _metric_values(mixed_summary, "isolation_portal_fail")
            a_up = _metric_values(mixed_summary, "isolation_ai_upload_ms")
            a_parse = _metric_values(mixed_summary, "isolation_ai_parse_ms")
            lines.append(
                f"- **Tổng quan:** Portal Read p95 = {p_read.get('p(95)', 0)} ms (tỷ lệ lỗi = {p_fail.get('rate', 0):.4f}) | Heavy AI Upload p95 = {a_up.get('p(95)', 0)} ms | Kafka+AI Parse p95 = {a_parse.get('p(95)', 0)} ms"
            )
        if mixed_buckets:
            meta = (mixed_summary or {}).get("meta") or {}
            s_start = float(meta.get("stormStartSeconds", 20))
            s_end = float(meta.get("stormEndSeconds", 110))
            before = [b for b in mixed_buckets if b["elapsed_s"] < s_start]
            during = [b for b in mixed_buckets if s_start <= b["elapsed_s"] <= s_end]
            after = [b for b in mixed_buckets if b["elapsed_s"] > s_end]
            lines.extend(
                [
                    "",
                    "| Giai đoạn | Số bucket | Portal RPS TB | Portal p95 TB (ms) | Tỷ lệ lỗi Portal |",
                    "| --- | ---: | ---: | ---: | ---: |",
                ]
            )
            for phase_name, slice_rows in (
                ("Trước bão tải AI", before),
                ("Trong lúc bão tải AI/OCR", during),
                ("Sau bão tải (hồi phục)", after),
            ):
                if slice_rows:
                    avg_rps = round(sum(r["portal_rps"] for r in slice_rows) / len(slice_rows), 2)
                    avg_p95 = round(sum(r["portal_p95_ms"] for r in slice_rows) / len(slice_rows), 2)
                    max_err = max(r["portal_error_rate"] for r in slice_rows)
                    lines.append(f"| {phase_name} | {len(slice_rows)} | {avg_rps} | {avg_p95} | {max_err:.4f} |")
        lines.append("")

    if rps_summary:
        reqs = _metric_values(rps_summary, "http_reqs")
        fail = _metric_values(rps_summary, "http_req_failed")
        dur = _metric_values(rps_summary, "http_req_duration")
        meta = rps_summary.get("meta") or {}
        lines.extend(
            [
                "## 4b. Kiểm thử sức chịu tải Open-Model đa Microservice (High-RPS Stress)",
                "",
                f"- **Kế hoạch:** `{meta.get('plan', rps_summary.get('profile'))}` (mục tiêu đỉnh `{meta.get('peakTargetRps', 'N/A')} req/s`) | **Tổng request:** {reqs.get('count', 0)} | **RPS TB đạt được:** {reqs.get('rate', 0)} req/s | **Tỷ lệ lỗi HTTP:** {fail.get('rate', 0):.4f}",
                f"- **Độ trễ HTTP tổng quát:** p50 = {dur.get('med', 0)} ms, p95 = {dur.get('p(95)', 0)} ms, max = {dur.get('max', 0)} ms",
                "",
                "| Microservice / Nhóm API | Số mẫu | p50 (ms) | p95 (ms) | Max (ms) |",
                "| --- | ---: | ---: | ---: | ---: |",
            ]
        )
        for key, label in RPS_SERVICE_LABELS:
            vals = _metric_values(rps_summary, key)
            if vals:
                clean_label = label.replace("\n", " ")
                sample_count = (rps_counts or {}).get(key, vals.get("count", "-"))
                lines.append(
                    f"| {clean_label} | {sample_count} | {vals.get('med', 0)} | {vals.get('p(95)', 0)} | {vals.get('max', 0)} |"
                )
        lines.append("")

    if firehose_summary:
        up_cnt = float(_metric_values(firehose_summary, "firehose_uploaded_cvs").get("count", 0.0))
        up_bytes = float(_metric_values(firehose_summary, "firehose_uploaded_bytes").get("count", 0.0))
        up_mib = round(up_bytes / (1024.0 * 1024.0), 2)
        dur_s = max(0.01, float(firehose_summary.get("testRunDurationMs") or 1.0) / 1000.0)
        up_vals = _metric_values(firehose_summary, "firehose_upload_ms")
        drained = float(_metric_values(firehose_summary, "firehose_drained_cvs").get("value", 0.0))
        failed = float(_metric_values(firehose_summary, "firehose_failed_cvs").get("value", 0.0))
        drain_ms = float(_metric_values(firehose_summary, "firehose_drain_duration_ms").get("value", 0.0))
        drain_rate = float(_metric_values(firehose_summary, "firehose_drain_rate_cv_per_min").get("value", 0.0))
        lines.extend(
            [
                "## 4c. Kafka Firehose — Bơm dồn cục & Xả hàng đợi (Non-blocking Ingestion)",
                "",
                f"- **Tổng CV đã bơm:** {int(up_cnt)} CV (**{up_mib} MiB**) | **Tốc độ bơm Producer:** {round(up_cnt / dur_s, 2)} CV/s ({round(up_mib / dur_s, 2)} MiB/s)",
                f"- **Upload API (`NFR-001`):** p50 = {up_vals.get('med', 0)} ms, p95 = {up_vals.get('p(95)', 0)} ms, max = {up_vals.get('max', 0)} ms",
                f"- **Xả hàng đợi Kafka (Consumer Drain):** {int(drained)} CV thành công, {int(failed)} thất bại | **Thời gian xả:** {round(drain_ms / 1000.0, 2)} s | **Tốc độ xử lý Worker:** {drain_rate} CV/phút",
                "",
            ]
        )

    if capacity_summary or capacity_analysis:
        lines.extend(["## 4d. Giới hạn chịu tải tối đa & Điểm gãy tải (Capacity / Breaking-Point)", ""])
        if capacity_analysis:
            sustained = capacity_analysis.get("max_sustainable_rps")
            peak = capacity_analysis.get("peak_rps")
            brk = capacity_analysis.get("breaking_point")
            if sustained:
                lines.append(
                    f"- **Tải bền vững tối đa đạt SLA (`p95 ≤ 1.000 ms`, lỗi `< 1%`):** **{sustained['rps']} req/s** (tại giây {sustained['elapsed_s']}, p95 = {sustained['p95_ms']} ms, p99 = {sustained['p99_ms']} ms)"
                )
            else:
                lines.append("- **Tải bền vững tối đa đạt SLA:** Không có cửa sổ nào đạt ngưỡng SLA")
            if peak:
                lines.append(
                    f"- **Thông lượng đỉnh thực đạt (Peak RPS):** **{peak['rps']} req/s** (tại giây {peak['elapsed_s']}, p95 = {peak['p95_ms']} ms, lỗi = {peak['error_rate'] * 100:.2f}%)"
                )
            if brk:
                lines.append(
                    f"- **Điểm gãy tải (Breaking Point):** **{brk['rps']} req/s** tại giây {brk['elapsed_s']} ({brk['reason']})"
                )
            else:
                lines.append("- **Điểm gãy tải:** Chưa chạm ngưỡng sụp tải (`lỗi < 5%` và `p95 < 3.000 ms`) trong dải thử nghiệm")
        if capacity_summary:
            c_reqs = _metric_values(capacity_summary, "http_reqs")
            c_dur = _metric_values(capacity_summary, "http_req_duration")
            c_drop = _metric_values(capacity_summary, "dropped_iterations")
            c_meta = capacity_summary.get("meta") or {}
            lines.append(
                f"- **Tổng quan lượt chạy:** mục tiêu đỉnh `{c_meta.get('maxTargetRps', 'N/A')} req/s` (`maxVUs={c_meta.get('maxVus', 'N/A')}`) | **Tổng request:** {c_reqs.get('count', 0)} | **Dropped iterations:** {int(c_drop.get('count', 0))} | **HTTP p95:** {c_dur.get('p(95)', 0)} ms | **HTTP p99:** {c_dur.get('p(99)', 'N/A')} ms"
            )
            lines.extend(
                [
                    "",
                    "| Microservice / Nhóm API | Số mẫu | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |",
                    "| --- | ---: | ---: | ---: | ---: | ---: |",
                ]
            )
            for key, label in RPS_SERVICE_LABELS:
                vals = _metric_values(capacity_summary, key)
                if vals:
                    clean_label = label.replace("\n", " ")
                    sample_count = (capacity_counts or {}).get(key, vals.get("count", "-"))
                    lines.append(
                        f"| {clean_label} | {sample_count} | {vals.get('med', 0)} | {vals.get('p(95)', 0)} | {vals.get('p(99)', '-')} | {vals.get('max', 0)} |"
                    )
        lines.append("")

    if docker_rows:
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for r in docker_rows:
            grouped[str(r["service"])].append(r)
        lines.extend(
            [
                "## 5. Tài nguyên container Docker khi chịu tải",
                "",
                "| Dịch vụ | Số mẫu | CPU TB (%) | CPU đỉnh (%) | RAM TB (MiB) | RAM đỉnh (MiB) |",
                "| --- | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for svc, items in sorted(grouped.items()):
            cpus = [float(i["cpu_pct"]) for i in items]
            mems = [float(i["mem_used_mib"]) for i in items]
            lines.append(
                f"| `{svc}` | {len(items)} | {sum(cpus)/len(cpus):.2f} | {max(cpus):.2f} | {sum(mems)/len(mems):.2f} | {max(mems):.2f} |"
            )
        lines.append("")

    if chart_names:
        lines.extend(["## 6. Biểu đồ đã xuất", ""])
        for name in chart_names:
            lines.append(f"- `{name}`")
        lines.append("")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines), encoding="utf-8")
    return out_path


def _parse_worker_compare_args(raw_items: list[str]) -> list[tuple[str, dict[str, Any]]]:
    items: list[tuple[str, dict[str, Any]]] = []
    for entry in raw_items:
        if "=" not in entry:
            raise ValueError(f"Expected LABEL=PATH for --worker-compare, got {entry!r}")
        label, path_str = entry.split("=", maxsplit=1)
        items.append((label.strip(), load_k6_summary(path_str.strip())))
    return items


def run_report(args: argparse.Namespace) -> int:
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    charts: list[str] = []

    read_summary = load_k6_summary(args.read_summary) if args.read_summary else None
    async_summary = load_k6_summary(args.async_summary) if args.async_summary else None
    mixed_summary = load_k6_summary(args.mixed_summary) if args.mixed_summary else None
    rps_summary = load_k6_summary(args.rps_summary) if args.rps_summary else None
    firehose_summary = load_k6_summary(args.firehose_summary) if args.firehose_summary else None
    capacity_summary = load_k6_summary(args.capacity_summary) if args.capacity_summary else None
    read_counts = count_ndjson_metric_points(args.read_ndjson) if args.read_ndjson else None
    async_counts = count_ndjson_metric_points(args.async_ndjson) if args.async_ndjson else None
    rps_counts = count_ndjson_metric_points(args.rps_ndjson) if args.rps_ndjson else None
    capacity_counts = count_ndjson_metric_points(args.capacity_ndjson) if args.capacity_ndjson else None
    docker_rows = load_docker_stats_csv(args.docker_stats_csv) if args.docker_stats_csv else []
    worker_items = _parse_worker_compare_args(args.worker_compare or [])

    if read_summary:
        p = render_read_latency_chart(read_summary, output_dir / "chart-01-read-latency-by-endpoint.png")
        if p:
            charts.append(p.name)

    if args.read_ndjson:
        buckets = aggregate_k6_ndjson(args.read_ndjson, bucket_seconds=args.bucket_seconds)
        p = render_throughput_timeline_chart(buckets, output_dir / "chart-02-read-throughput-timeline.png")
        if p:
            charts.append(p.name)

    tier_chart_written = False
    if async_summary:
        p = render_async_pipeline_chart(async_summary, output_dir / "chart-03-async-kafka-pipeline.png")
        if p:
            charts.append(p.name)
        p_tier = render_pdf_tier_chart(async_summary, output_dir / "chart-05-pdf-tier-latency.png")
        if p_tier:
            charts.append(p_tier.name)
            tier_chart_written = True

    if not tier_chart_written and firehose_summary:
        # Adapt firehose per-tier upload metrics for chart-05 if async_summary wasn't passed
        adapted = {"metrics": dict(firehose_summary.get("metrics") or {})}
        for _t, _lbl, fh_key in FIREHOSE_TIER_SPECS:
            up_key = fh_key.replace("firehose_upload_", "cv_upload_")
            if fh_key in adapted["metrics"] and up_key not in adapted["metrics"]:
                adapted["metrics"][up_key] = adapted["metrics"][fh_key]
        p_tier = render_pdf_tier_chart(adapted, output_dir / "chart-05-pdf-tier-latency.png")
        if p_tier:
            charts.append(p_tier.name)

    if args.docker_stats_csv and docker_rows:
        p = render_docker_resources_chart(args.docker_stats_csv, output_dir / "chart-04-docker-resources.png")
        if p:
            charts.append(p.name)

    worker_rows: list[dict[str, Any]] = []
    if worker_items:
        p_scale, worker_rows = render_worker_scaling_chart(
            worker_items, output_dir / "chart-06-worker-scaling.png"
        )
        if p_scale:
            charts.append(p_scale.name)

    mixed_buckets: list[dict[str, Any]] = []
    if args.mixed_ndjson:
        mixed_buckets = aggregate_mixed_ndjson(args.mixed_ndjson, bucket_seconds=args.bucket_seconds)
        meta = (mixed_summary or {}).get("meta") or {}
        p_iso = render_mixed_isolation_chart(
            mixed_buckets,
            float(meta.get("stormStartSeconds", 20)),
            float(meta.get("stormEndSeconds", 110)),
            output_dir / "chart-07-microservices-isolation.png",
        )
        if p_iso:
            charts.append(p_iso.name)

    rps_buckets: list[dict[str, Any]] = []
    if rps_summary or args.rps_ndjson:
        rps_buckets = aggregate_k6_ndjson(args.rps_ndjson, bucket_seconds=args.bucket_seconds) if args.rps_ndjson else []
        p_rps = render_rps_breakpoint_chart(
            rps_summary or {"metrics": {}},
            rps_buckets,
            output_dir / "chart-08-rps-breakpoint-by-service.png",
        )
        if p_rps:
            charts.append(p_rps.name)

    capacity_analysis: dict[str, Any] | None = None
    eff_cap_summary = capacity_summary
    eff_cap_buckets: list[dict[str, Any]] = []
    eff_cap_counts = capacity_counts
    if args.capacity_ndjson:
        eff_cap_buckets = aggregate_k6_ndjson(args.capacity_ndjson, bucket_seconds=args.bucket_seconds)
    elif rps_summary and (rps_summary.get("meta") or {}).get("plan") in {"capacity-max", "capacity-smoke"}:
        eff_cap_summary = rps_summary
        eff_cap_buckets = rps_buckets
        eff_cap_counts = rps_counts

    if eff_cap_buckets:
        capacity_analysis = analyze_capacity_buckets(eff_cap_buckets)
        p_cap = render_capacity_breaking_point_chart(
            eff_cap_buckets,
            capacity_analysis,
            output_dir / "chart-09-capacity-breaking-point.png",
        )
        if p_cap:
            charts.append(p_cap.name)

    write_markdown_report(
        output_dir / "report-3.7.5.md",
        environment_label=args.environment_label,
        is_mock=bool(args.is_mock),
        read_summary=read_summary,
        async_summary=async_summary,
        docker_rows=docker_rows,
        chart_names=charts,
        read_counts=read_counts,
        async_counts=async_counts,
        worker_rows=worker_rows,
        mixed_summary=mixed_summary,
        mixed_buckets=mixed_buckets,
        rps_summary=rps_summary,
        rps_counts=rps_counts,
        firehose_summary=firehose_summary,
        capacity_summary=eff_cap_summary,
        capacity_analysis=capacity_analysis,
        capacity_counts=eff_cap_counts,
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Generate Vietnamese k6 load test charts and Markdown report.")
    parser.add_argument("--read-summary", default="", help="Path to summary-read.json")
    parser.add_argument("--read-ndjson", default="", help="Path to raw-read.ndjson")
    parser.add_argument("--async-summary", default="", help="Path to summary-async.json")
    parser.add_argument("--async-ndjson", default="", help="Path to raw-async.ndjson")
    parser.add_argument("--mixed-summary", default="", help="Path to summary-mixed.json")
    parser.add_argument("--mixed-ndjson", default="", help="Path to raw-mixed.ndjson")
    parser.add_argument("--rps-summary", default="", help="Path to summary-rps.json")
    parser.add_argument("--rps-ndjson", default="", help="Path to raw-rps.ndjson")
    parser.add_argument("--firehose-summary", default="", help="Path to summary-firehose.json")
    parser.add_argument("--capacity-summary", default="", help="Path to summary-capacity.json")
    parser.add_argument("--capacity-ndjson", default="", help="Path to raw-capacity.ndjson")
    parser.add_argument("--docker-stats-csv", default="", help="Path to docker-stats.csv")
    parser.add_argument(
        "--worker-compare",
        action="append",
        default=[],
        help="Repeatable LABEL=SUMMARY_JSON_PATH for AI worker horizontal scaling comparison.",
    )
    parser.add_argument("--output-dir", required=True, help="Output directory for PNGs and report-3.7.5.md")
    parser.add_argument("--environment-label", default="Chưa ghi nhãn môi trường", help="Environment label")
    parser.add_argument("--bucket-seconds", type=int, default=5, help="Aggregation bucket width in seconds")
    parser.add_argument("--is-mock", action="store_true", help="Mark outputs clearly as offline mock verification")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return run_report(args)


if __name__ == "__main__":
    raise SystemExit(main())
