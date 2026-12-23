import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { CandidateDashboard } from "./CandidateDashboard";
import { apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";

vi.mock("../../shared/api/client", async (original) => ({ ...await original<typeof import("../../shared/api/client")>(), apiRequest: vi.fn() }));
const session = { accessToken: "test", roles: ["CANDIDATE"] } as AuthSession;
beforeEach(() => {
  vi.mocked(apiRequest).mockClear(); vi.mocked(apiRequest).mockImplementation(async (path) =>
    path === "/api/v2/cvs" ? [] : path === "/api/v2/dashboard" ? { metrics: { applications: 0, underReview: 0, shortlisted: 0 } }
      : { items: [], total: 0, page: 0, size: 4 }); });

it("uses real empty CV state and directs the candidate to upload", async () => {
  const navigate = vi.fn();
  render(<CandidateDashboard session={session} profile={null} onNavigate={navigate} onOpenJob={vi.fn()} />);
  expect(await screen.findByText("Bắt đầu với CV của bạn")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /CV sẵn sàng/ })).toHaveTextContent("0");
  expect(screen.queryByText("Chuẩn bị hồ sơ")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Tải CV lên →" }));
  expect(navigate).toHaveBeenCalledWith("cv");
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
});

it("shows a review action and opens the exact selected job", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => path === "/api/v2/cvs"
    ? [{ cvId: "cv", title: "CV", status: "ACTIVE", activeVersion: { processingStatus: "PARSED" } }]
    : path.startsWith("/api/v2/candidate/jobs?") ? { items: [{ jobId: "job-2", title: "React Developer", locationText: "Hà Nội", workMode: "HYBRID" }], total: 1, page: 0, size: 4 } : path === "/api/v2/dashboard" ? { metrics: {} } : { items: [], total: 0, page: 0, size: 4 });
  const open = vi.fn();
  render(<CandidateDashboard session={session} profile={null} onNavigate={vi.fn()} onOpenJob={open} />);
  expect(await screen.findByText("1 CV đang chờ bạn kiểm tra")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /React Developer/ }));
  expect(open).toHaveBeenCalledWith("job-2");
});

it("does not present an unavailable CV response as an empty library", async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error("Unavailable"));
  render(<CandidateDashboard session={session} profile={null} onNavigate={vi.fn()} onOpenJob={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Một số dữ liệu chưa tải được");
  expect(screen.queryByText("0 CV trong thư viện")).not.toBeInTheDocument();
  expect(screen.getAllByText("—")).toHaveLength(4);
});

it("opens application history from the application metrics", async () => {
  const navigate = vi.fn();
  render(<CandidateDashboard session={session} profile={null} onNavigate={navigate} onOpenJob={vi.fn()} />);
  await screen.findByText("Bắt đầu với CV của bạn");
  fireEvent.click(screen.getByRole("button", { name: /Đơn đã gửi/ }));
  expect(navigate).toHaveBeenCalledWith("applications");
});

it("displays application jobTitle and companyName even when job is absent from recent jobs preview", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/cvs") return [];
    if (path === "/api/v2/dashboard") return { metrics: { applications: 1, underReview: 0, shortlisted: 0 } };
    if (String(path).startsWith("/api/v2/candidate/applications?")) {
      return {
        items: [{ applicationId: "app-old", jobId: "old-job", jobTitle: "Principal Platform Engineer", companyName: "Acme Corp", status: "HIRED", appliedAt: "2026-10-01T00:00:00Z" }],
        total: 1,
        page: 0,
        size: 4
      };
    }
    return { items: [], total: 0, page: 0, size: 4 };
  });

  render(<CandidateDashboard session={session} profile={null} onNavigate={vi.fn()} onOpenJob={vi.fn()} />);
  expect(await screen.findByText("Principal Platform Engineer")).toBeInTheDocument();
  expect(screen.getByText(/Acme Corp/)).toBeInTheDocument();
  expect(screen.getByText("Đã tuyển dụng")).toBeInTheDocument();
});

it("navigates to the selected recent application deep link when clicked", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/cvs") return [];
    if (path === "/api/v2/dashboard") return { metrics: { applications: 1, underReview: 0, shortlisted: 0 } };
    if (String(path).startsWith("/api/v2/candidate/applications?")) {
      return {
        items: [{ applicationId: "app-42", jobId: "job-9", jobTitle: "Staff Platform Engineer", companyName: "Acme Corp", status: "INTERVIEW", appliedAt: "2026-10-01T00:00:00Z" }],
        total: 1,
        page: 0,
        size: 4
      };
    }
    return { items: [], total: 0, page: 0, size: 4 };
  });

  function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
  }

  render(
    <MemoryRouter initialEntries={["/candidate"]}>
      <LocationProbe />
      <CandidateDashboard session={session} profile={null} onNavigate={vi.fn()} onOpenJob={vi.fn()} />
    </MemoryRouter>
  );

  const row = await screen.findByRole("button", { name: /Staff Platform Engineer/ });
  fireEvent.click(row);
  expect(screen.getByTestId("location")).toHaveTextContent("/candidate/applications?application=app-42");
});

it("navigates to CV job recommendations when a confirmed CV is ready", async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === "/api/v2/cvs") {
      return [{ cvId: "cv-1", title: "Ready CV", status: "ACTIVE", activeVersion: { processingStatus: "CONFIRMED" } }];
    }
    if (path === "/api/v2/dashboard") return { metrics: { applications: 0, underReview: 0, shortlisted: 0 } };
    return { items: [], total: 0, page: 0, size: 4 };
  });

  const navigate = vi.fn();
  render(<CandidateDashboard session={session} profile={null} onNavigate={navigate} onOpenJob={vi.fn()} />);
  const buttons = await screen.findAllByRole("button", { name: "Gợi ý việc làm từ CV →" });
  expect(buttons.length).toBeGreaterThanOrEqual(1);
  fireEvent.click(buttons[0]);
  expect(navigate).toHaveBeenCalledWith("recommendations");
});
