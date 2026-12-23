import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";
import { DashboardPanel } from "./DashboardPanel";

vi.mock("../../shared/api/client", async (original) => ({
  ...await original<typeof import("../../shared/api/client")>(),
  apiRequest: vi.fn()
}));

const recruiterSession: AuthSession = {
  accessToken: "mock-token",
  userId: "recruiter-1",
  roles: ["RECRUITER"]
} as AuthSession;

describe("DashboardPanel Recruiter Action Center", () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockReset();
  });

  it("opens company setup from the empty recruiter dashboard", () => {
    const onNavigate = vi.fn();
    render(<DashboardPanel session={recruiterSession} onLogout={vi.fn()} onNavigate={onNavigate} />);

    expect(screen.getByRole("heading", { name: "Chưa có công ty tuyển dụng" })).toBeInTheDocument();
    expect(apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Công ty & Đội ngũ" }));
    expect(onNavigate).toHaveBeenCalledWith("company");
  });

  it("shows urgent action banner with submitted and underReview counts and routes to pendingJobId", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 3,
            publishedJobs: 2,
            draftJobs: 1,
            closedJobs: 0,
            applications: 5,
            submitted: 3,
            underReview: 1,
            shortlisted: 1
          },
          pendingJobId: "job-urgent-id",
          pendingJobTitle: "Senior Java Backend Engineer"
        };
      }
      if (path.startsWith("/api/v2/jobs?")) {
        return {
          items: [
            {
              jobId: "job-urgent-id",
              title: "Senior Java Backend Engineer",
              locationText: "Hà Nội",
              workMode: "HYBRID",
              openings: 2,
              status: "PUBLISHED",
              requirementsText: "Java Kafka Spring Boot"
            }
          ],
          total: 1,
          page: 0,
          size: 4
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    const onOpenJob = vi.fn();
    const onNavigate = vi.fn();

    render(
      <DashboardPanel
        session={recruiterSession}
        companyId="company-1"
        onLogout={vi.fn()}
        onNavigate={onNavigate}
        onOpenJob={onOpenJob}
      />
    );

    expect(await screen.findByText("4 hồ sơ cần xử lý")).toBeInTheDocument();
    expect(screen.queryByText("Tổng quan tuyển dụng")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mở Pipeline ứng viên" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Quản lý tin tuyển dụng/ })).not.toBeInTheDocument();
    expect(screen.getByText("3 hồ sơ mới nộp, 1 hồ sơ đang xem xét")).toBeInTheDocument();
    expect(screen.getByText("Senior Java Backend Engineer", { selector: "p" })).toBeInTheDocument();

    const actionButton = screen.getByRole("button", { name: "Xử lý vị trí này →" });
    fireEvent.click(actionButton);
    expect(onOpenJob).toHaveBeenCalledWith("job-urgent-id");
  });

  it("renders calm state when all applications have been reviewed", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 2,
            publishedJobs: 2,
            draftJobs: 0,
            closedJobs: 0,
            applications: 4,
            submitted: 0,
            underReview: 0,
            shortlisted: 4
          },
          pendingJobId: null,
          pendingJobTitle: null
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    render(
      <DashboardPanel
        session={recruiterSession}
        companyId="company-1"
        onLogout={vi.fn()}
      />
    );

    expect(await screen.findByText("Đã sơ loại hết")).toBeInTheDocument();
    expect(screen.getByText("Không có hồ sơ nào đang chờ sơ loại")).toBeInTheDocument();
  });

  it("counts draft jobs from backend metric and distinguishes closed from draft jobs in list", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 2,
            publishedJobs: 0,
            draftJobs: 1,
            closedJobs: 1,
            applications: 0,
            submitted: 0,
            underReview: 0
          }
        };
      }
      if (path.startsWith("/api/v2/jobs?")) {
        return {
          items: [
            {
              jobId: "job-draft",
              title: "Draft Job Position",
              openings: 1,
              status: "DRAFT",
              requirementsText: "React TypeScript"
            },
            {
              jobId: "job-closed",
              title: "Old Closed Position",
              openings: 1,
              status: "CLOSED",
              requirementsText: "Python"
            }
          ],
          total: 2,
          page: 0,
          size: 4
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    render(
      <DashboardPanel
        session={recruiterSession}
        companyId="company-1"
        onLogout={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(await screen.findByText("1 tin nháp")).toBeInTheDocument();
    expect(screen.getByText("Bản nháp")).toBeInTheDocument();
    expect(screen.getByText("Đã đóng")).toBeInTheDocument();
  });

  it("keeps cumulative shortlist rate and processed rate accurate when applications advance past SHORTLISTED", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 1,
            publishedJobs: 1,
            draftJobs: 0,
            closedJobs: 0,
            applications: 2,
            submitted: 0,
            underReview: 0,
            shortlisted: 0,
            interview: 1,
            offered: 0,
            hired: 1,
            rejected: 0,
            withdrawn: 0,
            reachedShortlisted: 2
          }
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    render(
      <DashboardPanel
        session={recruiterSession}
        companyId="company-1"
        onLogout={vi.fn()}
      />
    );

    expect(await screen.findByText(/Đã qua sơ loại:/)).toHaveTextContent("100%");
    expect(screen.getAllByText("Phỏng vấn").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Đã tuyển dụng").length).toBeGreaterThan(0);
    expect(screen.getByText(/Đã xử lý:/)).toHaveTextContent("Đã xử lý: 100% hồ sơ");
  });

  it("renders status donut and job breakdown bar charts for populated and zero metrics", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 4,
            publishedJobs: 2,
            draftJobs: 1,
            closedJobs: 1,
            applications: 10,
            submitted: 4,
            underReview: 3,
            shortlisted: 2,
            rejected: 1,
            withdrawn: 0
          }
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    const { unmount } = render(
      <DashboardPanel session={recruiterSession} companyId="company-1" onLogout={vi.fn()} />
    );

    expect(await screen.findByRole("img", { name: "Biểu đồ phân bố trạng thái hồ sơ" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Biểu đồ cơ cấu tin tuyển dụng" })).toBeInTheDocument();
    expect(screen.getByText("50% đang mở")).toBeInTheDocument();

    unmount();

    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith("/api/v2/dashboard")) {
        return {
          audience: "RECRUITER",
          metrics: {
            jobs: 0,
            publishedJobs: 0,
            draftJobs: 0,
            closedJobs: 0,
            applications: 0,
            submitted: 0,
            underReview: 0,
            shortlisted: 0,
            rejected: 0,
            withdrawn: 0
          }
        };
      }
      return { items: [], total: 0, page: 0, size: 4 };
    });

    render(<DashboardPanel session={recruiterSession} companyId="company-1" onLogout={vi.fn()} />);

    expect(await screen.findByRole("img", { name: "Biểu đồ phân bố trạng thái hồ sơ" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Biểu đồ cơ cấu tin tuyển dụng" })).toBeInTheDocument();
    expect(screen.getByText("0% đang mở")).toBeInTheDocument();
  });
});
