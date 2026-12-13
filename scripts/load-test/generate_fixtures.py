#!/usr/bin/env python3
"""Generate multi-tier synthetic IT CV PDFs (light, 2 MB, 5.5 MB, 2-page OCR scan) for load testing."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont


def _escape_pdf_text(line: str) -> str:
    return line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _deterministic_rgb_bytes(width: int, height: int, seed: int) -> bytes:
    """Create deterministic uncompressed RGB pixel data quickly without slow per-pixel loops."""
    total = width * height * 3
    block = bytearray()
    counter = 0
    while len(block) < 8192:
        digest = hashlib.sha256(f"{seed}:{counter}".encode("ascii")).digest()
        block.extend(digest)
        counter += 1
    repeats = (total // len(block)) + 1
    return (bytes(block) * repeats)[:total]


def _build_text_pdf(
    pages_lines: list[list[str]],
    *,
    image_specs: list[tuple[int, int, int, int]] | None = None,
) -> bytes:
    """
    Build a valid multi-page PDF 1.4 document with embedded Helvetica text and optional
    uncompressed RGB image XObjects to hit realistic multi-megabyte sizes.

    image_specs: list of (page_index, width, height, seed)
    """
    image_specs = image_specs or []
    images_by_page: dict[int, list[tuple[int, int, int]]] = {}
    for page_idx, width, height, seed in image_specs:
        images_by_page.setdefault(page_idx, []).append((width, height, seed))

    # Object numbering:
    # 1: Catalog
    # 2: Pages
    # 3: Font (/F1 Helvetica)
    # Then per page: Page obj, Content stream obj, plus any Image XObject objs
    objects: list[bytes] = [b"", b"", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    page_obj_ids: list[int] = []

    for page_idx, lines in enumerate(pages_lines):
        page_obj_id = len(objects) + 1
        content_obj_id = page_obj_id + 1
        page_imgs = images_by_page.get(page_idx, [])
        img_entries: list[tuple[str, int]] = []

        # Reserve page and content slots
        objects.append(b"")
        objects.append(b"")

        for img_i, (w, h, seed) in enumerate(page_imgs, start=1):
            img_obj_id = len(objects) + 1
            rgb = _deterministic_rgb_bytes(w, h, seed)
            img_stream = (
                f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} "
                f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length {len(rgb)} >>\nstream\n"
            ).encode("ascii") + rgb + b"\nendstream"
            objects.append(img_stream)
            img_entries.append((f"Im{img_i}", img_obj_id))

        # Build content stream
        escaped = [_escape_pdf_text(line) for line in lines]
        text_ops = "BT /F1 10.5 Tf 50 795 Td 14 TL " + " Tj T* ".join(f"({ln})" for ln in escaped) + " Tj ET\n"
        draw_ops = ""
        for alias, _obj_id in img_entries:
            draw_ops += f"q 90 0 0 60 470 745 cm /{alias} Do Q\n"
        stream_bytes = (draw_ops + text_ops).encode("latin-1")

        xobj_dict = ""
        if img_entries:
            refs = " ".join(f"/{alias} {obj_id} 0 R" for alias, obj_id in img_entries)
            xobj_dict = f" /XObject << {refs} >>"

        page_dict = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            f"/Resources << /Font << /F1 3 0 R >>{xobj_dict} >> /Contents {content_obj_id} 0 R >>"
        ).encode("ascii")
        content_stream = (
            f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii") + stream_bytes + b"\nendstream"
        )

        objects[page_obj_id - 1] = page_dict
        objects[content_obj_id - 1] = content_stream
        page_obj_ids.append(page_obj_id)

    kids = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objects[1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_obj_ids)} >>".encode("ascii")

    doc = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, obj in enumerate(objects, start=1):
        offsets.append(len(doc))
        doc.extend(f"{number} 0 obj\n".encode("ascii"))
        doc.extend(obj)
        doc.extend(b"\nendobj\n")

    xref_offset = len(doc)
    doc.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        doc.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    doc.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode("ascii")
    )
    return bytes(doc)


def _cv_pages_content(page_count: int, variant_label: str) -> list[list[str]]:
    base_page1 = [
        f"NGUYEN VAN MINH - SYNTHETIC {variant_label}",
        "Senior Backend & Distributed Systems Engineer (IT)",
        "Email: minh.synthetic@example.invalid | Location: Ha Noi, Viet Nam",
        "",
        "PROFESSIONAL SUMMARY",
        "Backend engineer with 5+ years of experience designing high-throughput microservices",
        "with Java, Spring Boot, PostgreSQL, Apache Kafka, Redis, Docker, and Kubernetes.",
        "Experienced in building React, TypeScript, and Python FastAPI analytical pipelines.",
        "",
        "SKILLS",
        "Languages: Java, Python, TypeScript, JavaScript, SQL, Bash",
        "Frameworks: Spring Boot, FastAPI, React, Node.js, SQLAlchemy, jOOQ",
        "Data & Messaging: PostgreSQL, Apache Kafka, Redis, MinIO, Flyway, Alembic",
        "DevOps & Cloud: Docker, Kubernetes, Linux, Git, CI/CD, AWS, Nginx, Prometheus",
        "",
        "EXPERIENCE",
        "01/2023 - 11/2026 | Senior Backend Engineer | CloudScale Tech (Synthetic)",
        "- Architected Spring Boot + Kafka event-driven recruitment & telemetry pipelines.",
        "- Reduced PostgreSQL query latency by 45% through composite indexing and read projections.",
        "- Operated containerized services on Docker and Kubernetes with automated CI/CD.",
        "",
        "03/2021 - 12/2022 | Software Engineer | DataFlow Solutions (Synthetic)",
        "- Built REST APIs with FastAPI, Python, PostgreSQL, and MinIO object storage.",
        "- Implemented React and TypeScript admin dashboards with strict schema validation.",
    ]
    base_page2 = [
        "EXPERIENCE (CONTINUED)",
        "06/2019 - 02/2021 | Junior Java Developer | FinCore Labs (Synthetic)",
        "- Maintained Java microservices, REST endpoints, and automated JUnit integration tests.",
        "- Collaborated with QA teams on load testing, Linux profiling, and SQL tuning.",
        "",
        "PROJECTS",
        "1. Distributed Document Ingestion Pipeline (Java, Kafka, Python, PostgreSQL, Docker)",
        "   - Processed concurrent PDF uploads via MinIO, transactional outbox, and worker pools.",
        "2. Enterprise Candidate Portal (React, TypeScript, Vite, Spring Cloud Gateway)",
        "   - Built responsive job search, real-time notifications, and PDF preview tooling.",
        "",
        "EDUCATION",
        "2015 - 2019 | Bachelor of Information Technology | Hanoi Synthetic University",
        "GPA: 3.65/4.00 | Focus: Distributed Systems & Software Engineering",
        "",
        "CERTIFICATES & LANGUAGES",
        "- AWS Certified Developer - Associate (Synthetic)",
        "- Kubernetes Application Developer (CKAD Synthetic)",
        "- English: Upper-Intermediate (IELTS 7.0 equivalent) | Vietnamese: Native",
    ]
    pages = [base_page1, base_page2]
    for extra_idx in range(3, page_count + 1):
        pages.append(
            [
                f"PORTFOLIO & ARCHITECTURE APPENDIX (PAGE {extra_idx})",
                f"Synthetic Load Benchmark Document - {variant_label}",
                "",
                "Selected Technical Achievements & Benchmarks:",
                f"- Module {extra_idx}.1: Kafka consumer group horizontal scaling across multi-worker pods.",
                f"- Module {extra_idx}.2: Idempotent outbox relay and dead-letter recovery for Java & Python.",
                f"- Module {extra_idx}.3: Full-text and structured skill matching across IT job families.",
                "- Core Stack Verified: Java, Spring Boot, PostgreSQL, Kafka, Docker, React, TypeScript, Python.",
            ]
        )
    return pages[:page_count]


def _resolve_ocr_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("C:/Windows/Fonts/segoeui.ttf"),
        Path("C:/Windows/Fonts/calibri.ttf"),
    ]
    try:
        import matplotlib.font_manager as fm

        dejavu = Path(fm.findfont("DejaVu Sans"))
        candidates.insert(0, dejavu)
    except Exception:
        pass

    for path in candidates:
        if path.is_file():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


def _build_ocr_scan_pdf(page1_lines: list[str], page2_lines: list[str]) -> bytes:
    """Render 2 A4 @ 200 DPI images with dark crisp text and save as an image-only PDF."""
    width, height = 1654, 2339
    heading_font = _resolve_ocr_font(38)
    body_font = _resolve_ocr_font(28)

    pages: list[Image.Image] = []
    for lines in (page1_lines, page2_lines):
        img = Image.new("RGB", (width, height), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)
        y = 95
        for idx, line in enumerate(lines):
            if not line:
                y += 28
                continue
            is_heading = idx == 0 or line.isupper()
            font = heading_font if is_heading else body_font
            draw.text((90, y), line, fill=(15, 23, 42), font=font)
            y += 56 if is_heading else 44
        pages.append(img)

    from io import BytesIO

    buf = BytesIO()
    pages[0].save(
        buf,
        format="PDF",
        resolution=200.0,
        save_all=True,
        append_images=pages[1:],
    )
    return buf.getvalue()


def generate_all_fixtures(output_dir: Path, *, force: bool = False) -> dict[str, Any]:
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = output_dir / "manifest.json"

    specs: list[tuple[str, str, int, Any]] = [
        (
            "cv-light-text.pdf",
            "light_text",
            2,
            lambda: _build_text_pdf(_cv_pages_content(2, "LIGHT TEXT CV")),
        ),
        (
            "cv-heavy-text-2mb.pdf",
            "heavy_text_2mb",
            5,
            lambda: _build_text_pdf(
                _cv_pages_content(5, "HEAVY 2MB CV"),
                image_specs=[(0, 1024, 720, 101)],
            ),
        ),
        (
            "cv-heavy-text-5mb.pdf",
            "heavy_text_5mb",
            6,
            lambda: _build_text_pdf(
                _cv_pages_content(6, "HEAVY 5.5MB CV"),
                image_specs=[(0, 1024, 940, 201), (1, 1024, 940, 202)],
            ),
        ),
        (
            "cv-heavy-text-8mb.pdf",
            "heavy_text_8mb",
            8,
            lambda: _build_text_pdf(
                _cv_pages_content(8, "HEAVY 8.5MB CV"),
                image_specs=[(0, 1024, 960, 301), (1, 1024, 960, 302), (2, 1024, 960, 303)],
            ),
        ),
        (
            "cv-scan-ocr-2page.pdf",
            "ocr_scan_2page",
            2,
            lambda: _build_ocr_scan_pdf(
                _cv_pages_content(2, "OCR SCAN CV")[0],
                _cv_pages_content(2, "OCR SCAN CV")[1],
            ),
        ),
    ]

    entries: list[dict[str, Any]] = []
    for filename, workload_type, pages, builder in specs:
        target = output_dir / filename
        if force or not target.is_file() or target.stat().st_size == 0:
            raw = builder()
            target.write_bytes(raw)
        else:
            raw = target.read_bytes()

        entries.append(
            {
                "filename": filename,
                "path": str(target.resolve()),
                "workload_type": workload_type,
                "pages": pages,
                "size_bytes": len(raw),
                "size_mib": round(len(raw) / (1024.0 * 1024.0), 3),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        )

    manifest = {
        "output_dir": str(output_dir.resolve()),
        "fixtures": entries,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Generate heavy multi-tier PDF fixtures for k6 load tests.")
    parser.add_argument(
        "--output-dir",
        default=".qa/load-test/fixtures",
        help="Target directory for generated PDF fixtures (gitignored).",
    )
    parser.add_argument("--force", action="store_true", help="Regenerate fixtures even if already present.")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    manifest = generate_all_fixtures(Path(args.output_dir), force=bool(args.force))
    for item in manifest["fixtures"]:
        size_kb = math.ceil(item["size_bytes"] / 1024.0)
        print(f"  {item['filename']}: {size_kb} KiB ({item['size_mib']} MiB), {item['pages']} pages [{item['workload_type']}]")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
