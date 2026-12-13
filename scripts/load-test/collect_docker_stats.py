#!/usr/bin/env python3
"""Collect periodic Docker container CPU/RAM statistics during load tests."""

from __future__ import annotations

import argparse
import csv
import json
import re
import subprocess
import sys
import time
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

SIZE_UNIT_MIB: dict[str, float] = {
    "B": 1.0 / (1024.0 * 1024.0),
    "KIB": 1.0 / 1024.0,
    "MIB": 1.0,
    "GIB": 1024.0,
    "TIB": 1024.0 * 1024.0,
    "KB": 1000.0 / (1024.0 * 1024.0),
    "MB": (1000.0 * 1000.0) / (1024.0 * 1024.0),
    "GB": (1000.0 * 1000.0 * 1000.0) / (1024.0 * 1024.0),
    "TB": (1000.0 * 1000.0 * 1000.0 * 1000.0) / (1024.0 * 1024.0),
}

SIZE_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)\s*$")
CSV_COLUMNS = [
    "timestamp",
    "container",
    "service",
    "cpu_pct",
    "mem_used_mib",
    "mem_limit_mib",
    "mem_pct",
    "pids",
]


def parse_size_to_mib(text: str) -> float:
    """Convert Docker memory size strings like '256.5MiB' or '1.5GiB' into MiB."""
    match = SIZE_RE.match(text.strip())
    if not match:
        raise ValueError(f"Unrecognized size string: {text!r}")
    value = float(match.group(1))
    unit = match.group(2).upper()
    if unit not in SIZE_UNIT_MIB:
        raise ValueError(f"Unsupported size unit {unit!r} in {text!r}")
    return round(value * SIZE_UNIT_MIB[unit], 4)


def parse_percent(text: str) -> float:
    """Parse Docker percentage strings like '12.34%' into a float."""
    cleaned = text.strip().rstrip("%").strip()
    if not cleaned or cleaned in {"--", "N/A"}:
        return 0.0
    return round(float(cleaned), 4)


def normalize_service_name(container_name: str) -> str:
    """Map Compose container names like 'datn-ai-worker-2' into readable service names."""
    name = container_name.strip().lstrip("/")
    known_services = (
        "gateway-service",
        "auth-service",
        "core-service",
        "ai-worker",
        "ai-api",
        "ai-service",
        "postgres",
        "kafka",
        "minio",
        "mailpit",
        "web",
    )
    for svc in known_services:
        idx = name.find(svc)
        if idx != -1:
            tail = name[idx:]
            if svc == "ai-worker" and re.match(r"^ai-worker-\d+$", tail):
                return tail
            if re.match(rf"^{re.escape(svc)}-1$", tail):
                return svc
            if re.match(rf"^{re.escape(svc)}-\d+$", tail):
                return tail
            return svc
    # Generic fallback: strip common compose prefix '<project>-' and trailing '-1'
    parts = name.split("-")
    if len(parts) >= 3 and parts[-1] == "1":
        return "-".join(parts[1:-1])
    if len(parts) >= 2 and parts[-1] == "1":
        return parts[0]
    return name


def parse_docker_stats_line(raw_json_line: str, timestamp_iso: str) -> dict[str, Any]:
    """Parse one JSON line from `docker stats --no-stream --format '{{json .}}'`."""
    record = json.loads(raw_json_line)
    container = str(record.get("Name") or record.get("Container") or "").strip()
    mem_usage = str(record.get("MemUsage") or "0B / 0B")
    mem_parts = [part.strip() for part in mem_usage.split("/", maxsplit=1)]
    mem_used_mib = parse_size_to_mib(mem_parts[0]) if mem_parts else 0.0
    mem_limit_mib = parse_size_to_mib(mem_parts[1]) if len(mem_parts) > 1 else 0.0

    pids_raw = str(record.get("PIDs") or "0").strip()
    pids = int(pids_raw) if pids_raw.isdigit() else 0

    return {
        "timestamp": timestamp_iso,
        "container": container,
        "service": normalize_service_name(container),
        "cpu_pct": parse_percent(str(record.get("CPUPerc") or "0%")),
        "mem_used_mib": mem_used_mib,
        "mem_limit_mib": mem_limit_mib,
        "mem_pct": parse_percent(str(record.get("MemPerc") or "0%")),
        "pids": pids,
    }


def summarize_stats(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate average and peak CPU/RAM per normalized service."""
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        grouped[str(row["service"])].append(row)

    services: dict[str, dict[str, Any]] = {}
    for service, items in sorted(grouped.items()):
        cpus = [float(item["cpu_pct"]) for item in items]
        mems = [float(item["mem_used_mib"]) for item in items]
        services[service] = {
            "samples": len(items),
            "avg_cpu_pct": round(sum(cpus) / len(cpus), 2),
            "peak_cpu_pct": round(max(cpus), 2),
            "avg_mem_mib": round(sum(mems) / len(mems), 2),
            "peak_mem_mib": round(max(mems), 2),
        }

    return {
        "total_rows": len(rows),
        "services": services,
    }


def sample_once(container_filter: re.Pattern[str] | None) -> list[dict[str, Any]]:
    """Run one non-streaming `docker stats` snapshot."""
    completed = subprocess.run(
        ["docker", "stats", "--no-stream", "--format", "{{json .}}"],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
    )
    if completed.returncode != 0:
        raise RuntimeError(
            f"docker stats failed (exit {completed.returncode}): {completed.stderr.strip()}"
        )
    now_iso = datetime.now(UTC).isoformat()
    rows: list[dict[str, Any]] = []
    for line in completed.stdout.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        parsed = parse_docker_stats_line(stripped, now_iso)
        if container_filter and not container_filter.search(parsed["container"]):
            continue
        rows.append(parsed)
    return rows


def run_collector(args: argparse.Namespace) -> int:
    output_csv = Path(args.output_csv)
    output_csv.parent.mkdir(parents=True, exist_ok=True)
    output_summary = Path(args.output_summary) if args.output_summary else None
    if output_summary:
        output_summary.parent.mkdir(parents=True, exist_ok=True)
    stop_file = Path(args.stop_file) if args.stop_file else None
    pattern = re.compile(args.container_filter) if args.container_filter else None

    all_rows: list[dict[str, Any]] = []
    deadline = time.monotonic() + max(1.0, float(args.max_duration))

    with output_csv.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        handle.flush()

        while time.monotonic() < deadline:
            if stop_file and stop_file.exists():
                break
            try:
                rows = sample_once(pattern)
                for row in rows:
                    writer.writerow(row)
                    all_rows.append(row)
                handle.flush()
            except Exception as exc:
                print(f"[collect_docker_stats] warning: {exc}", file=sys.stderr)

            sleep_until = min(deadline, time.monotonic() + max(0.5, float(args.interval)))
            while time.monotonic() < sleep_until:
                if stop_file and stop_file.exists():
                    break
                time.sleep(0.25)

    if output_summary:
        summary = summarize_stats(all_rows)
        output_summary.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Collect Docker container CPU/RAM metrics.")
    parser.add_argument("--output-csv", required=True, help="Destination CSV path.")
    parser.add_argument("--output-summary", default="", help="Optional summary JSON path.")
    parser.add_argument("--interval", type=float, default=2.0, help="Polling interval in seconds.")
    parser.add_argument("--max-duration", type=float, default=600.0, help="Maximum duration in seconds.")
    parser.add_argument("--stop-file", default="", help="Stop cleanly once this file exists.")
    parser.add_argument("--container-filter", default="", help="Optional regex matched against container names.")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return run_collector(args)


if __name__ == "__main__":
    raise SystemExit(main())
