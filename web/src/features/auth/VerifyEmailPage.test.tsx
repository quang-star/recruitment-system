import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VerifyEmailPage } from "./VerifyEmailPage";

describe("VerifyEmailPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("verifies email token and links post-verification CTA to canonical /login", async () => {
    const token = "verify-token-123";
    window.history.replaceState({}, "", `/verify-email?token=${token}`);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "Email đã được xác minh thành công." }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    render(<VerifyEmailPage />);

    expect(await screen.findByText("Email đã được xác minh thành công.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Quay lại trang chủ đăng nhập" })).toHaveAttribute("href", "/login");
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/v2/auth/verify-email");
    expect(JSON.parse(String(init?.body))).toEqual({ token });
  });
});
