import { useEffect, useRef, useState } from "react";

import { ApiClientError, apiRequest } from "../../shared/api/client";
import {
  type DesktopGoogleAuthResult,
  type GoogleConfig,
  detectGoogleSignInMode,
  loadGoogleIdentity,
  signInWithAndroidGoogle,
  signInWithDesktopGoogle
} from "../../shared/auth/google";

type Props = {
  onCredential: (credential: string, nonce: string) => Promise<void>;
  onDesktopCode?: (result: DesktopGoogleAuthResult, nonce: string) => Promise<void>;
  disabled?: boolean;
  promptText?: string;
  showTopDivider?: boolean;
};

function formatGoogleFailure(failure: unknown): string {
  if (failure instanceof ApiClientError) return failure.error.message;
  if (failure instanceof Error && failure.message.trim()) return failure.message;
  return "Không thể đăng nhập bằng Google. Vui lòng thử lại.";
}

export function GoogleSignIn({
  onCredential,
  onDesktopCode,
  disabled = false,
  promptText = "Hoặc tiếp tục với Google",
  showTopDivider = true
}: Props) {
  const mode = detectGoogleSignInMode();
  const container = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  const desktopCallback = useRef(onDesktopCode);
  const blocked = useRef(disabled);
  const mounted = useRef(true);
  callback.current = onCredential;
  desktopCallback.current = onDesktopCode;
  blocked.current = disabled;

  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "disabled" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [busyMessage, setBusyMessage] = useState("Đang xác minh tài khoản Google…");
  const [nativeClientId, setNativeClientId] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let processing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let buttonResize: ResizeObserver | undefined;
    setStatus("loading");
    setError(null);
    setNativeClientId("");

    async function prepare() {
      try {
        const config = await apiRequest<GoogleConfig>("/api/v2/auth/google/config");
        if (!active) return;

        if (mode === "android") {
          const clientId = config.clientId?.trim() ?? "";
          if (!clientId) {
            setStatus("disabled");
            return;
          }
          setNativeClientId(clientId);
          setStatus("ready");
          return;
        }

        if (mode === "desktop") {
          const desktopClientId = config.desktopClientId?.trim() ?? "";
          if (!desktopClientId || !desktopCallback.current) {
            setStatus("disabled");
            return;
          }
          setNativeClientId(desktopClientId);
          setStatus("ready");
          return;
        }

        if (!config.clientId) {
          setStatus("disabled");
          return;
        }
        const google = await loadGoogleIdentity();
        if (!active) return;
        const challenge = await apiRequest<{ nonce: string; expiresAt: string }>(
          "/api/v2/auth/google/challenge",
          { method: "POST" }
        );
        if (!active || !container.current) return;
        google.initialize({
          client_id: config.clientId,
          nonce: challenge.nonce,
          ux_mode: "popup",
          auto_select: false,
          callback: ({ credential }) => {
            if (!active || blocked.current || processing) return;
            processing = true;
            setBusy(true);
            setBusyMessage("Đang xác minh tài khoản Google…");
            setError(null);
            void callback.current(credential, challenge.nonce)
              .catch((failure: unknown) => {
                if (active) {
                  setError(
                    failure instanceof ApiClientError
                      ? failure.error.message
                      : "Không thể đăng nhập bằng Google. Vui lòng thử lại."
                  );
                  setStatus("error");
                }
              })
              .finally(() => {
                processing = false;
                if (active) setBusy(false);
              });
          }
        });
        const host = container.current;
        let renderedWidth = 0;
        const renderButton = () => {
          // The Vietnamese Google button needs 310px even when given a smaller width.
          const width = Math.min(host.parentElement?.clientWidth || 280, 400);
          if (!active || width === renderedWidth) return;
          renderedWidth = width;
          host.replaceChildren();
          google.renderButton(host, {
            ...(width < 310 ? { type: "icon" as const } : { type: "standard" as const, width }),
            theme: "outline",
            size: "large",
            text: "continue_with",
            locale: "vi"
          });
        };
        renderButton();
        if (typeof ResizeObserver !== "undefined" && host.parentElement) {
          buttonResize = new ResizeObserver(renderButton);
          buttonResize.observe(host.parentElement);
        }
        setStatus("ready");
        // Renew an unused challenge before expiry; a stale popup callback is ignored after cleanup.
        timer = setTimeout(() => {
          if (active) setAttempt((value) => value + 1);
        }, 4 * 60 * 1000);
      } catch (failure) {
        if (active) {
          setError(failure instanceof Error ? failure.message : "Không tải được đăng nhập Google.");
          setStatus("error");
        }
      }
    }

    void prepare();
    return () => {
      active = false;
      buttonResize?.disconnect();
      clearTimeout(timer);
    };
  }, [attempt, mode]);

  async function triggerNativeSignIn() {
    if (blocked.current || busy || !nativeClientId) return;
    setBusy(true);
    setError(null);
    setBusyMessage(
      mode === "desktop"
        ? "Đang chờ xác nhận đăng nhập Google trên trình duyệt…"
        : "Đang mở đăng nhập Google…"
    );
    try {
      const challenge = await apiRequest<{ nonce: string; expiresAt: string }>(
        "/api/v2/auth/google/challenge",
        { method: "POST" }
      );
      if (!mounted.current) return;

      if (mode === "android") {
        const credential = await signInWithAndroidGoogle(nativeClientId, challenge.nonce);
        if (!mounted.current) return;
        setBusyMessage("Đang xác minh tài khoản Google…");
        await callback.current(credential, challenge.nonce);
        return;
      }

      if (mode === "desktop" && desktopCallback.current) {
        const result = await signInWithDesktopGoogle(nativeClientId, challenge.nonce);
        if (!mounted.current) return;
        setBusyMessage("Đang xác minh tài khoản Google…");
        await desktopCallback.current(result, challenge.nonce);
      }
    } catch (failure) {
      if (mounted.current) {
        setError(formatGoogleFailure(failure));
      }
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  }

  if (status === "disabled") return null;
  return (
    <div
      className={
        showTopDivider
          ? "mt-5 pt-4 border-t border-border-subtle flex flex-col items-center gap-3 text-center"
          : "pt-1 flex flex-col items-center gap-3 text-center"
      }
    >
      <p className="text-xs font-medium text-ink-500 m-0">{promptText}</p>
      {mode === "web" ? (
        <div
          ref={container}
          hidden={status !== "ready"}
          inert={disabled || busy}
          aria-disabled={disabled || busy}
          className="flex justify-center max-w-full"
        />
      ) : (
        status === "ready" && (
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => void triggerNativeSignIn()}
            className="inline-flex h-10 w-full max-w-[280px] items-center justify-center gap-2.5 rounded-md border border-border-strong bg-white px-4 text-sm font-medium text-ink-800 shadow-xs transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.5c-.2 1.2-1 2.3-2.1 3v2.5h3.4c2-1.8 3-4.5 3-7.3Z"
              />
              <path
                fill="#34A853"
                d="M12 22c2.7 0 5-.9 6.6-2.5l-3.4-2.5c-.9.6-2 1-3.2 1-2.5 0-4.6-1.7-5.3-3.9H3.2v2.6A10 10 0 0 0 12 22Z"
              />
              <path
                fill="#FBBC05"
                d="M6.7 14.1c-.2-.6-.3-1.3-.3-2.1s.1-1.5.3-2.1V7.3H3.2A10 10 0 0 0 2 12c0 1.6.4 3.2 1.2 4.7l3.5-2.6Z"
              />
              <path
                fill="#EA4335"
                d="M12 6c1.4 0 2.7.5 3.7 1.4l2.8-2.8C16.9 3 14.7 2 12 2A10 10 0 0 0 3.2 7.3l3.5 2.6C7.4 7.7 9.5 6 12 6Z"
              />
            </svg>
            <span>Tiếp tục với Google</span>
          </button>
        )
      )}
      {status === "loading" && <p className="text-xs text-ink-500 m-0" role="status">Đang tải đăng nhập Google…</p>}
      {busy && <p className="text-xs font-medium text-brand-700 m-0" role="status">{busyMessage}</p>}
      {error && <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 m-0 w-full" role="alert">{error}</p>}
      {status === "error" && (
        <button
          type="button"
          className="text-xs font-semibold text-brand-700 hover:text-brand-800 underline underline-offset-2 disabled:opacity-50 cursor-pointer"
          disabled={disabled || busy}
          onClick={() => setAttempt((value) => value + 1)}
        >
          Thử lại Google
        </button>
      )}
    </div>
  );
}
