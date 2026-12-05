import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountSecurityPanel } from "./AccountSecurityPanel";
import { AuthSession, clearSession, loadSession, saveSession } from "../../shared/auth/session";

const session: AuthSession = {
  userId: "user-1",
  email: "user@example.invalid",
  hasPassword: true,
  accessToken: "valid-access",
  refreshToken: "valid-refresh",
  accessTokenExpiresAt: "2030-01-01T00:00:00Z",
  refreshTokenExpiresAt: "2030-01-02T00:00:00Z",
  roles: ["CANDIDATE"]
};

beforeEach(() => {
  clearSession();
  saveSession(session);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearSession();
});

it("keeps the user signed in and renders error in password card when current password is wrong", async () => {
  const onLogout = vi.fn();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const target = String(url);
    if (target.endsWith("/api/v2/auth/sessions")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (target.endsWith("/api/v2/auth/me")) {
      return new Response(
        JSON.stringify({ email: "user@example.invalid", hasPassword: true, googleLinked: false }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (target.endsWith("/api/v2/auth/change-password")) {
      return new Response(
        JSON.stringify({ code: "INVALID_CREDENTIALS", message: "Mật khẩu hiện tại không đúng." }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${target}`);
  });

  render(<AccountSecurityPanel session={session} onLogout={onLogout} />);

  fireEvent.change(await screen.findByLabelText("Mật khẩu hiện tại"), { target: { value: "wrong-password-1" } });
  fireEvent.change(screen.getByLabelText("Mật khẩu mới"), { target: { value: "NewStrongPass!2026" } });
  fireEvent.change(screen.getByLabelText("Nhập lại mật khẩu mới"), { target: { value: "NewStrongPass!2026" } });
  fireEvent.click(screen.getByRole("button", { name: "Đổi mật khẩu và đăng xuất mọi phiên" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Mật khẩu hiện tại không đúng.");
  await waitFor(() => expect(onLogout).not.toHaveBeenCalled());
  expect(loadSession()).toMatchObject(session);
});
