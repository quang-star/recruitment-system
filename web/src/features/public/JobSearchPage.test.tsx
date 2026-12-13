import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { apiRequest } from "../../shared/api/client";
import { JobSearchPage } from "./JobSearchPage";
import { JobDiscovery, PublicJob } from "./types";

vi.mock("../../shared/api/client", () => ({ apiRequest: vi.fn() }));
const discovery: JobDiscovery = { locations: ["Hà Nội"], categories: [
  { industryId: "1", specializationId: "3", name: "Phát triển web", jobCount: 13 }
] };
const job: PublicJob = { jobId: "42", companyId: "10", title: "Java Engineer", description: "API", requirementsText: "Java",
  benefitsText: null, locationText: "Hà Nội", workMode: "REMOTE", employmentType: "FULL_TIME", seniorityLevel: "Junior",
  openings: 1, salaryMin: 20000000, salaryMax: 30000000, salaryCurrency: "VND", salaryNegotiable: false };
beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (path) => path === "/api/v2/public/job-categories"
    ? [] : { items: [job], total: 13, page: 0, size: 12 });
  Element.prototype.scrollIntoView = vi.fn();
});

it("offers active industries and child specializations in a searchable picker", async () => {
  window.history.replaceState(null, "", "/?view=search");
  const industries = Array.from({ length: 15 }, (_, index) => ({
    id: String(index + 10), kind: "INDUSTRY", parentId: null, name: `Ngành ${index + 1}`, status: "ACTIVE"
  }));
  const childSpec = {
    id: "301", kind: "SPECIALIZATION", parentId: "24", name: "Kỹ thuật dữ liệu", status: "ACTIVE"
  };
  vi.mocked(apiRequest).mockImplementation(async (path) => path === "/api/v2/public/job-categories"
    ? [...industries, childSpec, { id: "99", kind: "INDUSTRY", parentId: null, name: "Chờ duyệt", status: "PENDING" }]
    : { items: [job], total: 13, page: 0, size: 12 });
  render(<JobSearchPage discovery={discovery} onSelectJob={vi.fn()} />);
  await screen.findByRole("link", { name: /Java Engineer/ });

  fireEvent.click(screen.getByRole("button", { name: "Lọc theo nhóm nghề" }));
  expect(await screen.findByRole("button", { name: /Ngành 15/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Chờ duyệt/ })).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Tìm nhanh ngành nghề hoặc chuyên môn"), { target: { value: "Ngành 15" } });
  fireEvent.click(screen.getByRole("button", { name: "Ngành 15" }));
  fireEvent.click(screen.getByRole("button", { name: "Tất cả trong Ngành 15" }));

  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => {
    const params = new URL(path, "http://test").searchParams;
    return params.get("industryId") === "24" && !params.has("specializationId");
  })).toBe(true));

  fireEvent.click(screen.getByRole("button", { name: "Lọc theo nhóm nghề" }));
  fireEvent.click(screen.getByRole("button", { name: "Ngành 15" }));
  fireEvent.click(screen.getByRole("button", { name: "Kỹ thuật dữ liệu" }));

  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => {
    const params = new URL(path, "http://test").searchParams;
    return params.get("industryId") === "24" && params.get("specializationId") === "301";
  })).toBe(true));
});

it("combines API category identities, salary, location, work mode and paging without a detail preview", async () => {
  render(<JobSearchPage discovery={discovery} onSelectJob={vi.fn()} />);
  await screen.findByRole("link", { name: /Java Engineer/ });
  fireEvent.click(screen.getByRole("button", { name: "Lọc theo nhóm nghề" }));
  fireEvent.click(screen.getByRole("button", { name: /Phát triển web/ }));
  fireEvent.change(screen.getByLabelText("Lọc theo mức lương"), { target: { value: "15_30" } });
  fireEvent.change(screen.getByLabelText("Địa điểm"), { target: { value: "Hà Nội" } });
  fireEvent.change(screen.getByLabelText("Lọc theo chế độ làm việc"), { target: { value: "REMOTE" } });
  await screen.findByRole("link", { name: /Java Engineer/ });
  fireEvent.click(screen.getByRole("button", { name: "Trang sau" }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => {
    const params = new URL(path, "http://test").searchParams;
    return params.get("industryId") === "1" && params.get("specializationId") === "3" && params.get("page") === "1"
      && params.get("minSalary") === "15000000" && params.get("maxSalary") === "30000000"
      && params.get("location") === "Hà Nội" && params.get("workMode") === "REMOTE";
  })).toBe(true));
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Ứng tuyển/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Xóa bộ lọc" }));
  expect(new URLSearchParams(window.location.search).has("page")).toBe(false);
});

it("retains query parameters in shareable job links and retries failed searches", async () => {
  window.history.replaceState(null, "", "/?view=search&q=Java&mode=REMOTE");
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error("Unavailable"));
  const onSelectJob = vi.fn();
  render(<JobSearchPage discovery={discovery} onSelectJob={onSelectJob} />);
  await screen.findByRole("alert");
  expect(screen.queryByText("Chưa tìm thấy việc làm phù hợp")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  const link = await screen.findByRole("link", { name: /Java Engineer/ });
  const params = new URL(link.getAttribute("href")!, "http://test").searchParams;
  expect(params.get("q")).toBe("Java"); expect(params.get("mode")).toBe("REMOTE"); expect(params.get("job")).toBe("42");
  fireEvent.click(link);
  expect(onSelectJob).toHaveBeenCalledWith(job);
});

it("supports explicit search submit, keyword clear button, quick keywords, and clickable skill tags", async () => {
  window.history.replaceState(null, "", "/?view=search");
  const onSelectJob = vi.fn();
  render(<JobSearchPage discovery={discovery} onSelectJob={onSelectJob} />);
  await screen.findByRole("link", { name: /Java Engineer/ });

  const input = screen.getByLabelText("Tìm kiếm việc làm");
  fireEvent.change(input, { target: { value: "Spring" } });
  fireEvent.click(screen.getByRole("button", { name: "Tìm kiếm" }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get("q")).toBe("Spring"));

  fireEvent.click(screen.getByRole("button", { name: "Xóa từ khóa" }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).has("q")).toBe(false));

  fireEvent.click(screen.getByRole("button", { name: "Lọc theo kỹ năng Java" }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get("q")).toBe("Java"));
  expect(onSelectJob).not.toHaveBeenCalled();
});

it("clears stale categoryName on category change and reset, and debounces typing with replaceState", async () => {
  window.history.replaceState(null, "", "/?view=search&industry=99&categoryName=Legacy");
  const replaceSpy = vi.spyOn(window.history, "replaceState");
  const pushSpy = vi.spyOn(window.history, "pushState");
  try {
    render(<JobSearchPage discovery={discovery} onSelectJob={vi.fn()} />);
    await screen.findByRole("link", { name: /Java Engineer/ });

    fireEvent.click(screen.getByRole("button", { name: "Lọc theo nhóm nghề" }));
    fireEvent.click(screen.getByRole("button", { name: /Phát triển web/ }));
    expect(new URLSearchParams(window.location.search).has("categoryName")).toBe(false);
    expect(new URLSearchParams(window.location.search).get("industry")).toBe("1");

    replaceSpy.mockClear();
    pushSpy.mockClear();
    fireEvent.change(screen.getByLabelText("Tìm kiếm việc làm"), { target: { value: "Kotlin" } });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("q")).toBe("Kotlin"));
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();

    window.history.replaceState(null, "", "/?view=search&industry=1&categoryName=Legacy");
    fireEvent.click(screen.getByRole("button", { name: "Xóa bộ lọc" }));
    expect(new URLSearchParams(window.location.search).has("categoryName")).toBe(false);
  } finally {
    replaceSpy.mockRestore();
    pushSpy.mockRestore();
    window.history.replaceState(null, "", "/");
  }
});
