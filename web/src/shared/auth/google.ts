import { Capacitor, registerPlugin } from "@capacitor/core";

export type GoogleIdentityApi = {
  initialize: (options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential: string }) => void;
    ux_mode: "popup";
    auto_select: boolean;
  }) => void;
  renderButton: (element: HTMLElement, options: {
    type: "standard" | "icon"; theme: "outline"; size: "large"; text: "continue_with"; locale: "vi"; width?: number;
  }) => void;
};

export type GoogleConfig = {
  clientId: string;
  desktopClientId?: string;
};

export type DesktopGoogleAuthResult = {
  code: string;
  codeVerifier: string;
  redirectUri: string;
};

export type GoogleSignInMode = "web" | "android" | "desktop";

type NativeGoogleSignInPlugin = {
  signIn: (options: { serverClientId: string; nonce: string }) => Promise<{ credential: string }>;
};

const NativeGoogleSignIn = registerPlugin<NativeGoogleSignInPlugin>("SmartRecruitmentGoogleSignIn");

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentityApi } };
    desktopAuth?: {
      googleSignIn: (options: { clientId: string; nonce: string }) => Promise<DesktopGoogleAuthResult>;
    };
  }
}

let loading: Promise<GoogleIdentityApi> | null = null;

export function detectGoogleSignInMode(): GoogleSignInMode {
  if (typeof window !== "undefined" && typeof window.desktopAuth?.googleSignIn === "function") {
    return "desktop";
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
    return "android";
  }
  return "web";
}

export async function signInWithAndroidGoogle(serverClientId: string, nonce: string): Promise<string> {
  const result = await NativeGoogleSignIn.signIn({ serverClientId, nonce });
  if (!result || typeof result.credential !== "string" || !result.credential.trim()) {
    throw new Error("Không nhận được mã xác thực từ Google. Vui lòng thử lại.");
  }
  return result.credential;
}

export async function signInWithDesktopGoogle(clientId: string, nonce: string): Promise<DesktopGoogleAuthResult> {
  if (typeof window === "undefined" || typeof window.desktopAuth?.googleSignIn !== "function") {
    throw new Error("Ứng dụng máy tính chưa sẵn sàng đăng nhập Google.");
  }
  const result = await window.desktopAuth.googleSignIn({ clientId, nonce });
  if (!result || !result.code || !result.codeVerifier || !result.redirectUri) {
    throw new Error("Không nhận được phản hồi đăng nhập Google. Vui lòng thử lại.");
  }
  return result;
}

export function loadGoogleIdentity(): Promise<GoogleIdentityApi> {
  if (window.google?.accounts.id) return Promise.resolve(window.google.accounts.id);
  if (loading) return loading;
  loading = new Promise<GoogleIdentityApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    const timer = window.setTimeout(() => fail(), 15000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      loading = null;
      reject(new Error("Không tải được đăng nhập Google. Kiểm tra kết nối và thử lại."));
    }
    script.onerror = fail;
    script.onload = () => {
      window.clearTimeout(timer);
      if (window.google?.accounts.id) resolve(window.google.accounts.id);
      else fail();
    };
    document.head.appendChild(script);
  });
  return loading;
}
