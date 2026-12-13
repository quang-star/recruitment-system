import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ParsedCvPayload, ParsedCvReview, ParsedCvReviewData } from "./ParsedCvReview";

function buildPayload(overrides: Partial<ParsedCvPayload> = {}): ParsedCvPayload {
  return {
    skills: [{ raw: "Java", normalizationStatus: "KNOWN", evidenceIds: [] }],
    experiences: [],
    projects: [],
    education: [],
    certificates: [],
    languages: [],
    summary: { totalExperienceMonths: 0, overallConfidence: 0.9, qualityFlags: [] },
    ...overrides
  };
}

function buildReview(payload: ParsedCvPayload): ParsedCvReviewData {
  return {
    revisionId: "rev-1",
    revisionNumber: 1,
    cvVersionId: "cv-ver-1",
    status: "PARSED",
    payload
  };
}

describe("ParsedCvReview spelling warnings", () => {
  it("renders read-only spelling suggestions with section labels, page numbers, and OCR note", () => {
    const payload = buildPayload({
      spellingWarnings: [
        {
          kind: "SKILL_TYPO",
          section: "SKILLS",
          page: 1,
          token: "Kubernets",
          suggestion: "Kubernetes",
          fromOcr: false
        },
        {
          kind: "COMMON_TYPO",
          section: "EXPERIENCE",
          page: null,
          token: "developement",
          suggestion: "development",
          fromOcr: true
        },
        {
          kind: "REPEATED_WORD",
          section: "PROJECTS",
          page: 2,
          token: "và và",
          suggestion: null,
          fromOcr: false
        }
      ]
    });

    render(
      <ParsedCvReview
        review={buildReview(payload)}
        draft={payload}
        dirty={false}
        saving={false}
        confirming={false}
        onDraftChange={vi.fn()}
        onSave={vi.fn()}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const region = screen.getByRole("region", { name: "Gợi ý kiểm tra chính tả" });
    expect(region).toBeInTheDocument();
    expect(screen.getByText("Gợi ý kiểm tra chính tả (3)")).toBeInTheDocument();
    expect(screen.getByText("Mục Kỹ năng (Trang 1):")).toBeInTheDocument();
    expect(screen.getByText(/Kubernetes/)).toBeInTheDocument();
    expect(screen.getByText("Mục Kinh nghiệm làm việc:")).toBeInTheDocument();
    expect(screen.getByText(/có thể do nhận dạng OCR từ bản scan/)).toBeInTheDocument();
    expect(screen.getByText("Mục Dự án (Trang 2):")).toBeInTheDocument();
    expect(screen.getByText(/Lặp từ/)).toBeInTheDocument();
    expect(region.querySelectorAll("a").length).toBe(0);
    expect(region.querySelectorAll("button").length).toBe(0);
    expect(screen.getByRole("button", { name: "Xác nhận bản phân tích" })).toBeEnabled();
  });

  it("hides the spelling suggestion card when there are no warnings", () => {
    const payload = buildPayload({ spellingWarnings: [] });
    render(
      <ParsedCvReview
        review={buildReview(payload)}
        draft={payload}
        dirty={false}
        saving={false}
        confirming={false}
        onDraftChange={vi.fn()}
        onSave={vi.fn()}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByRole("region", { name: "Gợi ý kiểm tra chính tả" })).not.toBeInTheDocument();
  });
});
