import { fireEvent, render, screen } from "@testing-library/react";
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

describe("ParsedCvReview experiences and lock state", () => {
  it("renders accessible experience fields, duration hint, and disables inputs when confirmed", () => {
    const onDraftChange = vi.fn();
    const payload = buildPayload({
      experiences: [
        {
          titleRaw: "Backend Developer",
          titleCanonical: null,
          companyRedacted: null,
          startMonth: "2024-01",
          endMonth: null,
          isCurrent: true,
          responsibilities: ["Xây dựng API", "Tối ưu truy vấn"],
          skillIds: [],
          evidenceIds: [],
          confidence: 0.95
        }
      ],
      summary: { totalExperienceMonths: 18, overallConfidence: 0.9, qualityFlags: [] }
    });

    const { rerender } = render(
      <ParsedCvReview
        review={buildReview(payload)}
        draft={payload}
        dirty={false}
        saving={false}
        confirming={false}
        onDraftChange={onDraftChange}
        onSave={vi.fn()}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByLabelText("Chức danh 1")).toHaveValue("Backend Developer");
    expect(screen.getByLabelText("Trách nhiệm 1")).toHaveValue("Xây dựng API\nTối ưu truy vấn");
    expect(screen.getByLabelText("Bắt đầu công việc 1")).toHaveValue("2024-01");
    expect(screen.getByLabelText("Đang làm việc 1")).toBeChecked();
    expect(screen.getByLabelText("Kết thúc công việc 1")).toBeDisabled();
    expect(screen.getByText("(≈ 1 năm 6 tháng)")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Chức danh 1"), { target: { value: "Senior Backend" } });
    expect(onDraftChange).toHaveBeenCalledWith(
      expect.objectContaining({
        experiences: [expect.objectContaining({ titleRaw: "Senior Backend" })]
      })
    );

    rerender(
      <ParsedCvReview
        review={{ ...buildReview(payload), status: "CONFIRMED" }}
        draft={payload}
        dirty={false}
        saving={false}
        confirming={false}
        onDraftChange={onDraftChange}
        onSave={vi.fn()}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByLabelText("Chức danh 1")).toBeDisabled();
    expect(screen.getByLabelText("Trách nhiệm 1")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Xóa kinh nghiệm 1" })).toBeDisabled();
  });
});
