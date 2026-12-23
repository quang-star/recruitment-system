import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";
import { CandidateRecommendationsPanel } from "./CandidateRecommendationsPanel";

vi.mock("../../shared/api/client", async (original) => ({
  ...(await original<typeof import("../../shared/api/client")>()),
  apiRequest: vi.fn()
}));

const session = {
  userId: "100",
  accessToken: "test-token",
  roles: ["CANDIDATE"]
} as AuthSession;

const confirmedCv = {
  cvId: "11",
  title: "Backend Java CV",
  status: "ACTIVE",
  version: 0,
  activeVersion: {
    cvVersionId: "101",
    originalFilename: "java-cv.pdf",
    sizeBytes: 2048,
    processingStatus: "CONFIRMED",
    version: 1,
    failureCode: null
  }
};

const secondConfirmedCv = {
  cvId: "12",
  title: "Frontend React CV",
  status: "ACTIVE",
  version: 0,
  activeVersion: {
    cvVersionId: "102",
    originalFilename: "react-cv.pdf",
    sizeBytes: 2048,
    processingStatus: "CONFIRMED",
    version: 1,
    failureCode: null
  }
};

const unconfirmedCv = {
  cvId: "13",
  title: "Draft Parsed CV",
  status: "ACTIVE",
  version: 0,
  activeVersion: {
    cvVersionId: "103",
    originalFilename: "draft.pdf",
    sizeBytes: 1024,
    processingStatus: "PARSED",
    version: 1,
    failureCode: null
  }
};

const baseRecommendation = {
  rank: 1,
  jobId: "201",
  jobVersionId: "301",
  companyId: "401",
  status: "COMPLETED" as const,
  finalScore: 86,
  algorithmVersion: "baseline-v7",
  taxonomyVersion: "1.0.2",
  qualityFlags: [],
  explanation: {
    components: [
      { name: "REQUIRED_SKILLS", weight: 45, score: 1, contribution: 45, details: {} }
    ],
    claims: [
      { type: "SUPPORTED", component: "REQUIRED_SKILLS", subject: "REQUIRED_SKILL", label: "Java" },
      { type: "SUPPORTED", component: "REQUIRED_SKILLS", subject: "REQUIRED_SKILL", label: "Spring Boot" }
    ],
    confidence: 0.92
  },
  summary: {
    matchLevel: "EXCELLENT" as const,
    headline: "Hồ sơ của bạn rất phù hợp với vị trí này!",
    advice: "Bạn đáp ứng hầu hết kỹ năng trọng yếu. Hãy tự tin ứng tuyển ngay!",
    supportedSkills: ["Java", "Spring Boot"],
    missingSkills: [],
    uncertainSkills: [],
    totalRequiredSkills: 2,
    matchedRequiredSkills: 2
  }
};

const secondRecommendation = {
  rank: 2,
  jobId: "202",
  jobVersionId: "302",
  companyId: "402",
  status: "COMPLETED" as const,
  finalScore: 55,
  algorithmVersion: "baseline-v7",
  taxonomyVersion: "1.0.2",
  qualityFlags: ["PARTIAL_REQUIREMENTS"],
  explanation: {
    components: [
      { name: "REQUIRED_SKILLS", weight: 45, score: 0.5, contribution: 22.5, details: {} }
    ],
    claims: [
      { type: "SUPPORTED", component: "REQUIRED_SKILLS", subject: "REQUIRED_SKILL", label: "Java" },
      { type: "MISSING", component: "REQUIRED_SKILLS", subject: "REQUIRED_SKILL", label: "Kafka" }
    ],
    confidence: 0.8
  },
  summary: {
    matchLevel: "POTENTIAL" as const,
    headline: "Hồ sơ tiềm năng, có một số kỹ năng phù hợp.",
    advice: "Hãy làm rõ các dự án thực tế trong đơn ứng tuyển.",
    supportedSkills: ["Java"],
    missingSkills: ["Kafka"],
    uncertainSkills: [],
    totalRequiredSkills: 2,
    matchedRequiredSkills: 1
  }
};

const sampleJobs = [
  {
    jobId: "201",
    jobVersionId: "301",
    companyId: "401",
    companyName: "Alpha Tech",
    title: "Senior Java Backend Engineer",
    description: "Build APIs",
    requirementsText: "Java, Spring Boot",
    benefitsText: null,
    locationText: "Hà Nội",
    province: "Hà Nội",
    workMode: "HYBRID",
    employmentType: "FULL_TIME",
    seniorityLevel: "SENIOR",
    openings: 2,
    salaryMin: 30000000,
    salaryMax: 45000000,
    salaryCurrency: "VND",
    salaryPeriod: "MONTH",
    salaryNegotiable: false,
    matchingSupported: true
  },
  {
    jobId: "202",
    jobVersionId: "302",
    companyId: "402",
    companyName: "Beta Cloud",
    title: "Java & Kafka Developer",
    description: "Event systems",
    requirementsText: "Java, Kafka",
    benefitsText: null,
    locationText: "Đà Nẵng",
    province: "Đà Nẵng",
    workMode: "REMOTE",
    employmentType: "FULL_TIME",
    seniorityLevel: "MIDDLE",
    openings: 1,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: "VND",
    salaryPeriod: "MONTH",
    salaryNegotiable: true,
    matchingSupported: true
  }
];

function setupDefaultMocks() {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === "/api/v2/cvs") return [confirmedCv, secondConfirmedCv];
    if (String(path).startsWith("/api/v2/candidate/applications?")) {
      return {
        items: [{ applicationId: "app-201", jobId: "201", status: "UNDER_REVIEW" }],
        total: 1,
        page: 0,
        size: 100
      };
    }
    if (path === "/api/v2/public/jobs/discovery") {
      return { locations: ["Hà Nội", "Đà Nẵng"], categories: [] };
    }
    if (path === "/api/v2/public/companies") {
      return [
        { companyId: "401", legalName: "Alpha Tech", displayName: "Alpha Tech", slug: "alpha", description: "IT", websiteUrl: "", countryCode: "VN" },
        { companyId: "402", legalName: "Beta Cloud", displayName: "Beta Cloud", slug: "beta", description: "IT", websiteUrl: "", countryCode: "VN" }
      ];
    }
    if (path === "/api/v2/matching-requests/recommendations") {
      const body = JSON.parse(String(options?.body ?? "{}"));
      const items =
        body.cvVersionId === "102"
          ? [secondRecommendation]
          : body.minScore >= 60
            ? [baseRecommendation]
            : [baseRecommendation, secondRecommendation];
      return {
        cvVersionId: body.cvVersionId,
        cvRevisionId: "901",
        algorithmVersion: "baseline-v7",
        taxonomyVersion: "1.0.2",
        asOfMonth: "2026-12",
        evaluatedJobsCount: 2,
        totalMatchedCount: items.length,
        degradedCount: 0,
        cvQualityFlags: [],
        items
      };
    }
    if (String(path).startsWith("/api/v2/public/jobs/batch?")) {
      return sampleJobs;
    }
    if (String(path).startsWith("/api/v2/candidate/jobs?jobId=202")) {
      return { items: [sampleJobs[1]], total: 1, page: 0, size: 1 };
    }
    return [];
  });
}

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  setupDefaultMocks();
});

describe("CandidateRecommendationsPanel", () => {
  it("does not restart ranking when the company directory arrives late", async () => {
    const defaults = vi.mocked(apiRequest).getMockImplementation()!;
    let finish!: () => void;
    const directory = new Promise<void>((resolve) => { finish = resolve; });
    vi.mocked(apiRequest).mockImplementation(async (path, options) => {
      if (path === "/api/v2/public/companies") await directory;
      return defaults(path, options);
    });
    render(
      <MemoryRouter>
        <CandidateRecommendationsPanel session={session} onOpenCvLibrary={vi.fn()} onOpenJob={vi.fn()} onOpenCompany={vi.fn()} />
      </MemoryRouter>
    );
    expect(await screen.findByText("Senior Java Backend Engineer")).toBeVisible();
    await act(async () => { finish(); });
    expect(vi.mocked(apiRequest).mock.calls.filter(([path]) =>
      path === "/api/v2/matching-requests/recommendations"
    )).toHaveLength(1);
  });

  it("offers a narrower search when ranking times out", async () => {
    const defaults = vi.mocked(apiRequest).getMockImplementation()!;
    vi.mocked(apiRequest).mockImplementation(async (path, options) => {
      if (path === "/api/v2/matching-requests/recommendations") {
        throw new ApiClientError(504, {
          code: "HTTP_ERROR", message: "Request failed with status 504", details: {},
          correlationId: "c1", timestamp: "2026-12-21T00:00:00Z"
        });
      }
      return defaults(path, options);
    });
    render(
      <MemoryRouter>
        <CandidateRecommendationsPanel session={session} onOpenCvLibrary={vi.fn()} onOpenJob={vi.fn()} onOpenCompany={vi.fn()} />
      </MemoryRouter>
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("chọn một địa điểm hoặc chế độ làm việc");
    expect(screen.getByRole("button", { name: "Thử lại" })).toBeEnabled();
  });

  it("loads ranked job recommendations, displays match ratings and breakdown, and marks applied jobs", async () => {
    render(
      <MemoryRouter initialEntries={["/candidate/recommendations"]}>
        <CandidateRecommendationsPanel
          session={session}
          onOpenCvLibrary={vi.fn()}
          onOpenJob={vi.fn()}
          onOpenCompany={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(await screen.findByText("Senior Java Backend Engineer")).toBeInTheDocument();
    const request = vi.mocked(apiRequest).mock.calls.find(([path]) => path === "/api/v2/matching-requests/recommendations");
    expect(JSON.parse(String(request?.[1]?.body))).not.toHaveProperty("offset");
    expect(screen.getByText("Java & Kafka Developer")).toBeInTheDocument();
    expect(screen.getByText("#1")).toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();
    expect(screen.getByText(/Đã đối chiếu/)).toHaveTextContent("2");
    expect(screen.getByText("Đã ứng tuyển · Đang xem xét")).toBeInTheDocument();

    const secondCard = screen.getByText("Java & Kafka Developer").closest("article")!;
    expect(within(secondCard).getByText("Chưa thấy trong CV: Kafka")).toBeInTheDocument();
    expect(within(secondCard).queryByText(/Hãy làm rõ các dự án/)).not.toBeInTheDocument();
    expect(within(secondCard).getByRole("button", { name: "Ứng tuyển với CV này" })).toBeInTheDocument();

    fireEvent.click(within(secondCard).getByRole("button", { name: /Xem phân tích chi tiết/ }));
    expect(within(secondCard).getByText(/Hãy làm rõ các dự án/)).toBeInTheDocument();
    expect(await within(secondCard).findByText("Đối chiếu kỹ năng bắt buộc")).toBeInTheDocument();
  });

  it("switches CV and applies filters including hide applied and minScore", async () => {
    render(
      <MemoryRouter initialEntries={["/candidate/recommendations?cv=12"]}>
        <CandidateRecommendationsPanel
          session={session}
          onOpenCvLibrary={vi.fn()}
          onOpenJob={vi.fn()}
          onOpenCompany={vi.fn()}
        />
      </MemoryRouter>
    );

    const cvSelect = await screen.findByLabelText("Chọn CV gợi ý việc làm");
    expect(cvSelect).toHaveValue("12");
    await waitFor(() =>
      expect(vi.mocked(apiRequest)).toHaveBeenCalledWith(
        "/api/v2/matching-requests/recommendations",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"cvVersionId":"102"')
        })
      )
    );

    fireEvent.change(cvSelect, { target: { value: "11" } });
    expect(await screen.findByText("Senior Java Backend Engineer")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Ẩn việc đã ứng tuyển"));
    expect(await screen.findByText("Java & Kafka Developer")).toBeInTheDocument();
    expect(screen.queryByText("Senior Java Backend Engineer")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Mức độ phù hợp tối thiểu"), { target: { value: "60" } });
    await waitFor(() =>
      expect(vi.mocked(apiRequest)).toHaveBeenCalledWith(
        "/api/v2/matching-requests/recommendations",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"minScore":60')
        })
      )
    );
    expect(screen.getByLabelText("Hiển thị kết quả tham khảo")).toBeDisabled();
  });

  it("uses older applications and continues past 20 applied jobs without showing stale JD scores", async () => {
    const defaults = vi.mocked(apiRequest).getMockImplementation()!;
    const applied = Array.from({ length: 20 }, (_, i) => ({
      ...baseRecommendation, rank: i + 1, jobId: String(201 + i)
    }));
    vi.mocked(apiRequest).mockImplementation(async (path, options) => {
      if (String(path).startsWith("/api/v2/candidate/applications?")) {
        const page = String(path).includes("page=1") ? 1 : 0;
        const items = page ? applied : Array.from({ length: 100 }, (_, i) => ({ jobId: String(500 + i) }));
        return { page, size: 100, total: 120, items: items.map(item => ({ ...item, status: "UNDER_REVIEW", applicationId: item.jobId })) };
      }
      if (path === "/api/v2/matching-requests/recommendations") {
        const { offset } = JSON.parse(String(options?.body));
        const items = offset === 20 ? [{ ...secondRecommendation, rank: 21, jobId: "221" }] : applied;
        return { items, totalMatchedCount: 21, evaluatedJobsCount: 21, cvQualityFlags: [], degradedCount: 0 };
      }
      if (String(path).startsWith("/api/v2/public/jobs/batch?")) {
        return [sampleJobs[0], { ...sampleJobs[1], jobId: "221" }];
      }
      return defaults(path, options);
    });
    render(<MemoryRouter><CandidateRecommendationsPanel session={session} onOpenCvLibrary={vi.fn()}
      onOpenJob={vi.fn()} onOpenCompany={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText("Đã ứng tuyển · Đang xem xét")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Ẩn việc đã ứng tuyển"));
    expect(await screen.findByText("Java & Kafka Developer")).toBeInTheDocument();
    expect(screen.getByText("#21")).toBeInTheDocument();
    expect(screen.queryByText("Senior Java Backend Engineer")).not.toBeInTheDocument();
  });

  it("drops a score if the public job has switched to another JD version", async () => {
    const defaults = vi.mocked(apiRequest).getMockImplementation()!;
    vi.mocked(apiRequest).mockImplementation(async (path, options) =>
      String(path).startsWith("/api/v2/public/jobs/batch?")
        ? [{ ...sampleJobs[0], jobVersionId: "999" }, sampleJobs[1]]
        : defaults(path, options)
    );
    render(<MemoryRouter><CandidateRecommendationsPanel session={session} onOpenCvLibrary={vi.fn()}
      onOpenJob={vi.fn()} onOpenCompany={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText("Java & Kafka Developer")).toBeInTheDocument();
    expect(screen.queryByText("Senior Java Backend Engineer")).not.toBeInTheDocument();
  });

  it("shows empty guidance when candidate has no CVs or only unconfirmed CVs", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === "/api/v2/cvs") return [];
      return { locations: [], categories: [] };
    });
    const openLibrary = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <CandidateRecommendationsPanel
          session={session}
          onOpenCvLibrary={openLibrary}
          onOpenJob={vi.fn()}
          onOpenCompany={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(await screen.findByText("Tải lên CV để nhận gợi ý việc làm phù hợp")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Đi tới CV của tôi" }));
    expect(openLibrary).toHaveBeenCalledOnce();

    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === "/api/v2/cvs") return [unconfirmedCv];
      return { locations: [], categories: [] };
    });
    rerender(
      <MemoryRouter key="unconfirmed">
        <CandidateRecommendationsPanel
          session={{ ...session, accessToken: "token-2" }}
          onOpenCvLibrary={openLibrary}
          onOpenJob={vi.fn()}
          onOpenCompany={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(await screen.findByText("CV của bạn chưa được xác nhận để gợi ý việc làm")).toBeInTheDocument();
  });

  it("surfaces CV_SKILLS_UNAVAILABLE warning, DEGRADED cautious display, and error retry", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === "/api/v2/cvs") return [confirmedCv];
      if (String(path).startsWith("/api/v2/candidate/applications?")) return { items: [], total: 0, page: 0, size: 100 };
      if (path === "/api/v2/public/jobs/discovery") return { locations: [], categories: [] };
      if (path === "/api/v2/public/companies") return [];
      if (path === "/api/v2/matching-requests/recommendations") {
        return {
          cvVersionId: "101",
          cvRevisionId: "901",
          algorithmVersion: "baseline-v7",
          taxonomyVersion: "1.0.2",
          asOfMonth: "2026-12",
          evaluatedJobsCount: 1,
          totalMatchedCount: 1,
          degradedCount: 1,
          cvQualityFlags: ["CV_SKILLS_UNAVAILABLE"],
          items: [
            {
              ...baseRecommendation,
              status: "DEGRADED",
              finalScore: 0,
              qualityFlags: ["NO_REQUIRED_SKILLS", "CV_SKILLS_UNAVAILABLE"],
              summary: {
                ...baseRecommendation.summary,
                headline: "Tin tuyển dụng chưa nêu kỹ năng bắt buộc, kết quả chỉ mang tính tham khảo.",
                supportedSkills: [],
                missingSkills: [],
                totalRequiredSkills: 0,
                matchedRequiredSkills: 0
              }
            }
          ]
        };
      }
      if (String(path).startsWith("/api/v2/public/jobs/batch?")) return [sampleJobs[0]];
      return [];
    });

    render(
      <MemoryRouter>
        <CandidateRecommendationsPanel
          session={session}
          onOpenCvLibrary={vi.fn()}
          onOpenJob={vi.fn()}
          onOpenCompany={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(await screen.findByText(/CV đã chọn chưa có kỹ năng được xác minh/)).toBeInTheDocument();
    expect(screen.getByText(/kết quả chỉ mang tính tham khảo/)).toBeInTheDocument();
    expect(screen.queryByText(/\/5 sao/)).not.toBeInTheDocument();

    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === "/api/v2/cvs") return [confirmedCv];
      if (path === "/api/v2/matching-requests/recommendations") {
        throw new ApiClientError(503, {
          code: "CORE_JOB_POOL_UNAVAILABLE",
          message: "Unavailable",
          details: {},
          correlationId: "c1",
          timestamp: "2026-12-14T00:00:00Z"
        });
      }
      return { locations: [], categories: [], items: [], total: 0, page: 0, size: 100 };
    });

    fireEvent.click(screen.getByRole("button", { name: "Làm mới gợi ý" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Chưa thể tải danh sách việc làm đang mở tuyển dụng");
  });
});
