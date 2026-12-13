import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { apiRequest } from "./shared/api/client";
import { AuthSession, clearSession, loadSession, saveSession } from "./shared/auth/session";

vi.mock("./features/candidate/CandidateProfilePage", () => ({ CandidateProfilePage: ({ onLogout }: { onLogout: () => void }) =>
  <section><h1>Candidate workspace</h1><input aria-label="Unsaved draft" /><button onClick={onLogout}>Logout</button></section> }));
vi.mock("./features/public/PublicHomePage", () => ({ PublicHomePage: () => <h1>Public home</h1> }));
vi.mock("./features/recruiter/RecruiterWorkspace", () => ({ RecruiterWorkspace: () => <h1>Recruiter workspace</h1> }));
vi.mock("./features/admin/AdminWorkspace", () => ({ AdminWorkspace: () => <h1>Admin workspace</h1> }));

const session: AuthSession = { userId: "user-1", accessToken: "old-access", refreshToken: "old-refresh",
  accessTokenExpiresAt: "2026-09-30T00:00:00Z", refreshTokenExpiresAt: "2026-12-01T00:00:00Z", roles: ["CANDIDATE"] };
const me = { userId: "user-1", roles: ["CANDIDATE"], status: "ACTIVE", emailVerified: true };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => { clearSession(); saveSession(session); });
afterEach(() => { vi.restoreAllMocks(); clearSession(); });

it("keeps a stored session and blocks the workspace until a failed verification is retried successfully", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Network unavailable"));
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Phiên được giữ lại");
  expect(loadSession()).toEqual(session);
  expect(screen.queryByText("Candidate workspace")).not.toBeInTheDocument();
  expect(screen.queryByText("Public home")).not.toBeInTheDocument();
  fetchMock.mockResolvedValueOnce(json(me));
  fireEvent.click(screen.getByRole("button", { name: "Thử xác minh lại" }));
  expect(await screen.findByText("Candidate workspace")).toBeInTheDocument();
});

it("keeps an unsaved draft mounted while refresh rotates the token", async () => {
  const next = { ...session, accessToken: "new-access", refreshToken: "new-refresh" };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/auth/me")) return json(me);
    if (String(url).endsWith("/auth/refresh")) return json(next);
    return new Headers(init?.headers).get("Authorization") === "Bearer new-access" ? json({ ok: true })
      : json({ code: "HTTP_ERROR", message: "Expired" }, 401);
  });
  render(<App />);
  const input = await screen.findByLabelText("Unsaved draft");
  fireEvent.change(input, { target: { value: "Still editing" } });
  await act(async () => { await apiRequest("/api/v2/operation", { accessToken: session.accessToken }); });
  expect(screen.getByLabelText("Unsaved draft")).toBe(input);
  expect(input).toHaveValue("Still editing");
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/me"))).toHaveLength(1);
});

it("returns to login when startup refresh confirms that the stored session is invalid", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).endsWith("/auth/refresh") ? json({ code: "INVALID_REFRESH_TOKEN", message: "Expired" }, 401)
      : json({ code: "HTTP_ERROR", message: "Expired" }, 401));
  render(<App />);
  expect(await screen.findByText("Public home")).toBeInTheDocument();
  expect(loadSession()).toBeNull();
});

it("clears local state immediately when the user logs out even if the server is unavailable", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/auth/me")) return json(me);
    throw new TypeError("Network unavailable");
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Logout" }));
  expect(await screen.findByText("Public home")).toBeInTheDocument();
  expect(loadSession()).toBeNull();
});

it("returns to the home route when logging out from a protected security route", async () => {
  window.history.replaceState(null, "", "/candidate/security");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/auth/me")) return json(me);
    return new Response(null, { status: 204 });
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Logout" }));
  expect(await screen.findByText("Public home")).toBeInTheDocument();
  expect(window.location.pathname).toBe("/");
  expect(loadSession()).toBeNull();
});

it("lets an existing candidate accept an invitation, retry refresh and enter either workspace", async () => {
  const token = "a".repeat(64);
  window.history.replaceState(null, "", "/accept-invitation?token=" + token);
  const upgraded = { ...session, roles: ["CANDIDATE", "RECRUITER"], accessToken: "new-access", refreshToken: "new-refresh" };
  let refreshAttempts = 0;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/auth/me")) return json(me);
    if (String(url).endsWith("/auth/refresh")) {
      return ++refreshAttempts === 1 ? json({ code: "UNAVAILABLE", message: "Unavailable" }, 503) : json(upgraded);
    }
    return json({ companyId: "42", role: "RECRUITER", status: "ACTIVE" });
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Chấp nhận lời mời" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cập nhật phiên đăng nhập" }));
  const acceptCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/company-invitations/accept"));
  expect(acceptCalls).toHaveLength(1);
  expect(acceptCalls[0]?.[1]?.body).toBe(JSON.stringify({ token }));
  expect(new Headers(acceptCalls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer old-access");
  fireEvent.click(await screen.findByRole("link", { name: "Mở không gian tuyển dụng" }));
  expect(await screen.findByText("Recruiter workspace")).toBeInTheDocument();
  expect(loadSession()).toEqual(upgraded);
  act(() => {
    window.history.pushState(null, "", "/candidate");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(await screen.findByText("Candidate workspace")).toBeInTheDocument();
  window.history.replaceState(null, "", "/");
});

it("blocks recruiter workspace on narrow mobile viewports with a desktop notice and logout action while keeping candidates allowed", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })));
  try {
    const recruiterSession: AuthSession = { ...session, roles: ["RECRUITER"] };
    saveSession(recruiterSession);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/auth/me")) return json({ ...me, roles: ["RECRUITER"] });
      return new Response(null, { status: 204 });
    });

    const { unmount } = render(<App />);
    expect(await screen.findByRole("heading", { name: "Không gian này chỉ hỗ trợ màn hình máy tính" })).toBeInTheDocument();
    expect(screen.queryByText("Recruiter workspace")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
    expect(await screen.findByText("Public home")).toBeInTheDocument();
    expect(loadSession()).toBeNull();
    unmount();

    saveSession(session);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json(me));
    render(<App />);
    expect(await screen.findByText("Candidate workspace")).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("lets a multi-role candidate+admin user switch between workspaces and return from narrow admin gate", async () => {
  const adminCandidateSession: AuthSession = { ...session, roles: ["CANDIDATE", "SYSTEM_ADMIN"] };
  saveSession(adminCandidateSession);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ ...me, roles: ["CANDIDATE", "SYSTEM_ADMIN"] }));

  const view = render(<App />);
  expect(await screen.findByText("Candidate workspace")).toBeInTheDocument();

  act(() => {
    window.history.pushState(null, "", "/admin/companies");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(await screen.findByText("Admin workspace")).toBeInTheDocument();
  view.unmount();

  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })));
  try {
    window.history.replaceState(null, "", "/admin/companies");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Không gian này chỉ hỗ trợ màn hình máy tính" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Về không gian Ứng viên" }));
    expect(await screen.findByText("Candidate workspace")).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  }
});
