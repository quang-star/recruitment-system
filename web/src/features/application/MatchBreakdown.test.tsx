import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MatchBreakdown } from "./MatchBreakdown";

describe("MatchBreakdown", () => {
  it("identifies a Job skill as an exact name comparison outside the shared taxonomy", () => {
    render(<MatchBreakdown match={{ status: "COMPLETED", finalScore: 100,
      algorithmVersion: "baseline-v5", taxonomyVersion: "1", qualityFlags: ["JOB_SCOPED_SKILLS"],
      explanation: { components: [], claims: [{ type: "SUPPORTED", subject: "JOB_REQUIRED_SKILL",
        label: "NewFrameworkX" }] } }} />);
    expect(screen.getByText(/kỹ năng riêng của Job, đối chiếu tên chính xác/)).toBeInTheDocument();
  });
  it("opens the referenced snapshot page without exposing internal evidence IDs", () => {
    const view = vi.fn();
    render(<MatchBreakdown onViewCv={view} match={{ status: "COMPLETED", finalScore: 75,
      algorithmVersion: "baseline-v4", taxonomyVersion: "1", qualityFlags: [],
      explanation: { components: [], claims: [{ type: "SUPPORTED", subject: "REQUIRED_SKILL", label: "Java",
        cvLocations: [{ id: "private-evidence-id", page: 2, start: 10, end: 14 }] }] } }} />);
    fireEvent.click(screen.getByText("Xem CV trang 2"));
    expect(view).toHaveBeenCalledWith(2);
    expect(screen.queryByText("private-evidence-id")).toBeNull();
  });
  it("renders versioned score components and missing skill claims", () => {
    render(<MatchBreakdown match={{
      status: "DEGRADED",
      finalScore: 62.5,
      algorithmVersion: "baseline-v1",
      taxonomyVersion: "1.0.0",
      qualityFlags: ["PARTIAL_REQUIREMENTS"],
      explanation: {
        components: [{ name: "REQUIRED_SKILLS", weight: 45, score: 0.5,
          contribution: 22.5, details: { matched: 1, required: 2 } }],
        claims: [{ type: "MISSING", subject: "REQUIRED_SKILL", label: "Kafka",
          cvEvidenceIds: [], jdEvidenceIds: ["jd-evidence"] }]
      }
    }} />);

    expect(screen.getByText("Chưa đủ căn cứ xếp hạng bằng sao")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByText("62.5/100")).not.toBeInTheDocument();
    expect(screen.getAllByText("Chưa đủ căn cứ chấm điểm · Cần xem thủ công").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Kỹ năng bắt buộc")).not.toBeNull();
    expect(screen.getByText(/Chưa tìm thấy trong CV:\s+Kafka/)).not.toBeNull();
    expect(screen.getByText(/tham chiếu CV 0, JD 1/)).not.toBeNull();
    expect(screen.getByText(/baseline-v1.*taxonomy 1.0.0/)).not.toBeNull();
    expect(screen.getByText(/Kết quả chỉ hỗ trợ sàng lọc/)).not.toBeNull();
  });
  it("does not present insufficient data or inapplicable criteria as a score", () => {
    render(<MatchBreakdown match={{ status: "INSUFFICIENT_DATA", finalScore: 0,
      algorithmVersion: "baseline-v4", taxonomyVersion: "1", qualityFlags: [],
      explanation: { components: [{ name: "EDUCATION_LANGUAGE", weight: 0, score: 1,
        contribution: 0, details: {} }], claims: [] } }} />);
    expect(screen.getByText("Chưa đủ dữ liệu để đánh giá")).toBeInTheDocument();
    expect(screen.getByText("Không áp dụng")).toBeInTheDocument();
    expect(screen.queryByText("0.0/100")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
  it("renders distinct badges and separate groups for supported, missing, and uncertain claims", () => {
    render(<MatchBreakdown match={{
      status: "COMPLETED",
      finalScore: 80,
      algorithmVersion: "baseline-v5",
      taxonomyVersion: "1.0.0",
      qualityFlags: [],
      explanation: {
        components: [],
        claims: [
          { type: "SUPPORTED", subject: "REQUIRED_SKILL", label: "Java" },
          { type: "MISSING", subject: "REQUIRED_SKILL", label: "Kubernetes" },
          { type: "UNCERTAIN", subject: "REQUIRED_SKILL", label: "AWS" }
        ]
      }
    }} />);
    expect(screen.getByText("1 đáp ứng")).toBeInTheDocument();
    expect(screen.getByText("1 chưa tìm thấy")).toBeInTheDocument();
    expect(screen.getByText("1 chưa chắc chắn")).toBeInTheDocument();
    expect(screen.getByText("Đã tìm thấy bằng chứng trong CV")).toBeInTheDocument();
    expect(screen.getByText("Chưa tìm thấy trong CV")).toBeInTheDocument();
    expect(screen.getByText("Chưa chắc chắn · Cần phỏng vấn hoặc kiểm tra thêm")).toBeInTheDocument();
  });
  it("renders v7 confidence, penalty banner, and component claims separately from required skill counts", () => {
    render(<MatchBreakdown match={{
      status: "COMPLETED",
      finalScore: 68.5,
      algorithmVersion: "baseline-v7",
      taxonomyVersion: "1.0.0",
      qualityFlags: ["CRITICAL_REQUIREMENT_PENALTY"],
      explanation: {
        confidence: 0.86,
        penalty: 7.5,
        penaltyVersion: "penalty-v1",
        components: [{ name: "TITLE_SENIORITY", weight: 10, score: 1, contribution: 10, details: { seniorityEvaluated: true } }],
        claims: [
          { type: "SUPPORTED", component: "REQUIRED_SKILLS", subject: "REQUIRED_SKILL", label: "Java" },
          { type: "COMPONENT_SUPPORTED", component: "TITLE_SENIORITY", subject: "COMPONENT_CRITERION", label: "Chức danh nhóm BACKEND · cấp SENIOR" },
          { type: "COMPONENT_PARTIAL", component: "RESPONSIBILITY_SIMILARITY", subject: "COMPONENT_CRITERION", label: "Tương đồng trách nhiệm công việc", limitationCode: "LEXICAL_NGRAM_SIMILARITY_ONLY" }
        ]
      }
    }} />);
    expect(screen.getByText("Độ tin cậy rubric: 86%")).toBeInTheDocument();
    expect(screen.getByText(/Giảm trừ thiếu tiêu chí trọng yếu \(penalty-v1\): −7\.5/)).toBeInTheDocument();
    expect(screen.getByText("1 đáp ứng")).toBeInTheDocument();
    expect(screen.getByText(/Chức danh nhóm BACKEND · cấp SENIOR/)).toBeInTheDocument();
    expect(screen.getByText(/Chỉ so sánh mức độ trùng khớp từ khóa mô tả công việc/)).toBeInTheDocument();
  });

  it("renders related skill source note and Vietnamese quality flag descriptions", () => {
    render(<MatchBreakdown match={{
      status: "COMPLETED",
      finalScore: 60,
      algorithmVersion: "baseline-v7",
      taxonomyVersion: "1.0.0",
      qualityFlags: ["RELATED_SKILL_INFERRED"],
      explanation: {
        components: [],
        claims: [
          {
            type: "UNCERTAIN",
            component: "REQUIRED_SKILLS",
            subject: "REQUIRED_SKILL",
            label: "Java",
            limitationCode: "RELATED_SKILL_MATCH",
            relatedSkills: ["Spring Boot"]
          }
        ]
      }
    }} />);
    expect(screen.getByText(/ghi nhận bán phần từ: Spring Boot/)).toBeInTheDocument();
    expect(screen.getByText(/Có kỹ năng được ghi nhận bán phần qua công nghệ liên quan/)).toBeInTheDocument();
  });

  it("renders hybrid 85/15 breakdown callout and semantic component label", () => {
    render(<MatchBreakdown match={{
      status: "COMPLETED",
      finalScore: 73.5,
      algorithmVersion: "hybrid-baseline-v7-minilm-85-15-v1",
      taxonomyVersion: "1.0.0",
      qualityFlags: [],
      explanation: {
        components: [
          { name: "REQUIRED_SKILLS", weight: 45, score: 0.8, contribution: 36, details: {} },
          {
            name: "SEMANTIC_SIMILARITY",
            weight: 15,
            score: 0.85,
            contribution: 12.75,
            details: { baselineWeight: 85, semanticWeight: 15, baselineScore: 71.5, semanticScore: 85.0, hybridScore: 73.5 }
          }
        ],
        claims: []
      }
    }} />);
    expect(screen.getByText("Tương đồng ngữ nghĩa (Embedding)")).toBeInTheDocument();
    expect(screen.getByText(/Điểm kết hợp Hybrid \(85% tiêu chí cấu trúc \+ 15% ngữ nghĩa\): rule-based 71\.5 · embedding 85\.0 → tổng 73\.5\./)).toBeInTheDocument();
  });
});
