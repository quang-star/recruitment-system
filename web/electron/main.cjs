const { app, BrowserWindow, ipcMain, net, protocol, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const appOrigin = "app://smart-recruitment";
const localWebOrigin = resolveApiOrigin();
const apiHeaders = [
  "accept", "authorization", "content-type", "idempotency-key", "range", "x-correlation-id"
];
const oauthCallbackPath = "/oauth2/google/callback";
const oauthTimeoutMs = 3 * 60 * 1000;

let mainWindow = null;
let cancelPendingGoogleFlow = null;

function resolveApiOrigin() {
  const fromEnv = process.env.SMART_RECRUITMENT_API_ORIGIN;
  if (typeof fromEnv === "string" && /^https?:\/\//i.test(fromEnv.trim())) {
    return fromEnv.trim().replace(/\/+$/, "");
  }
  try {
    const configPath = path.join(__dirname, "config.json");
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (typeof parsed?.apiOrigin === "string" && /^https?:\/\//i.test(parsed.apiOrigin.trim())) {
        return parsed.apiOrigin.trim().replace(/\/+$/, "");
      }
    }
  } catch {
    // Ignore malformed optional desktop config and fall back to local development origin.
  }
  return "http://127.0.0.1:5173";
}

protocol.registerSchemesAsPrivileged([{
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true }
}]);

async function forwardApiRequest(request, url) {
  if (request.initiatorOrigin !== appOrigin) {
    return new Response("Forbidden", { status: 403 });
  }

  const upstream = new URL(localWebOrigin);
  upstream.pathname = url.pathname;
  upstream.search = url.search;
  const headers = new Headers({ "accept-encoding": "identity" });
  for (const name of apiHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  try {
    return await fetch(upstream, {
      method: request.method,
      headers,
      body: request.body,
      duplex: "half",
      redirect: "error",
      signal: request.signal
    });
  } catch {
    return Response.json({ message: "Không thể kết nối tới dịch vụ tuyển dụng." }, { status: 503 });
  }
}

function renderCallbackPage(title, message) {
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 32px; background: #f8fafc; color: #0f172a; display: flex; justify-content: center; align-items: center; min-height: 100vh; box-sizing: border-box; }
    .card { max-width: 440px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; text-align: center; box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06); }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #475569; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${message}</p>
  </div>
</body>
</html>`;
}

function sendHtml(res, statusCode, title, message, onFlushed) {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Connection": "close",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"
  });
  res.end(renderCallbackPage(title, message), onFlushed);
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function constantTimeMatch(expected, actual) {
  if (typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function startDesktopGoogleSignIn(clientId, nonce) {
  const trimmedClientId = typeof clientId === "string" ? clientId.trim() : "";
  const trimmedNonce = typeof nonce === "string" ? nonce.trim() : "";
  if (!trimmedClientId || trimmedClientId.length > 256 || /\s/.test(trimmedClientId)) {
    return Promise.reject(new Error("Cấu hình Google Desktop không hợp lệ."));
  }
  if (trimmedNonce.length < 64 || trimmedNonce.length > 128) {
    return Promise.reject(new Error("Phiên xác thực Google không hợp lệ."));
  }

  if (cancelPendingGoogleFlow) {
    cancelPendingGoogleFlow(new Error("Đã bắt đầu phiên đăng nhập Google mới."));
  }

  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutHandle = null;
    const sockets = new Set();

    const server = http.createServer((req, res) => {
      let requestUrl;
      try {
        requestUrl = new URL(req.url || "/", "http://127.0.0.1");
      } catch {
        sendHtml(res, 400, "Yêu cầu không hợp lệ", "Vui lòng quay lại ứng dụng Smart Recruitment và thử lại.");
        return;
      }

      if (req.method !== "GET" || requestUrl.pathname !== oauthCallbackPath) {
        sendHtml(res, 404, "Không tìm thấy trang", "Vui lòng quay lại ứng dụng Smart Recruitment.");
        return;
      }

      const returnedState = requestUrl.searchParams.get("state");
      if (!constantTimeMatch(state, returnedState)) {
        sendHtml(res, 400, "Phiên xác thực không khớp", "Bạn có thể đóng tab này và thử đăng nhập lại trong ứng dụng.", () => {
          finish(new Error("Phiên đăng nhập Google không hợp lệ. Vui lòng thử lại."));
        });
        return;
      }

      const oauthError = requestUrl.searchParams.get("error");
      if (oauthError) {
        const cancelled = oauthError === "access_denied";
        sendHtml(
          res,
          200,
          cancelled ? "Đã hủy đăng nhập" : "Đăng nhập không thành công",
          "Bạn có thể đóng tab trình duyệt này và quay lại ứng dụng Smart Recruitment.",
          () => finish(new Error(cancelled
            ? "Bạn đã hủy đăng nhập Google."
            : "Không thể hoàn tất đăng nhập Google trên trình duyệt."))
        );
        return;
      }

      const code = requestUrl.searchParams.get("code");
      if (!code || code.length > 2048) {
        sendHtml(res, 400, "Thiếu mã xác thực", "Vui lòng quay lại ứng dụng Smart Recruitment và thử lại.", () => {
          finish(new Error("Không nhận được mã xác thực từ Google. Vui lòng thử lại."));
        });
        return;
      }

      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      const redirectUri = `http://127.0.0.1:${port}${oauthCallbackPath}`;
      sendHtml(
        res,
        200,
        "Đăng nhập Google thành công",
        "Bạn có thể đóng tab trình duyệt này và quay lại ứng dụng Smart Recruitment.",
        () => finish(null, { code, codeVerifier, redirectUri })
      );
    });

    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });

    function cleanup(immediate = false) {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      if (cancelPendingGoogleFlow === cancel) {
        cancelPendingGoogleFlow = null;
      }
      try { server.close(); } catch { /* ignore */ }
      if (immediate) {
        for (const socket of sockets) {
          socket.destroy();
        }
        sockets.clear();
        return;
      }
      const closeTimer = setTimeout(() => {
        for (const socket of sockets) {
          socket.destroy();
        }
        sockets.clear();
      }, 150);
      if (typeof closeTimer.unref === "function") closeTimer.unref();
    }

    function finish(error, payload) {
      if (settled) return;
      settled = true;
      cleanup(false);
      focusMainWindow();
      if (error) reject(error);
      else resolve(payload);
    }

    function cancel(reason) {
      if (settled) return;
      settled = true;
      cleanup(true);
      reject(reason instanceof Error ? reason : new Error("Đã hủy đăng nhập Google."));
    }

    cancelPendingGoogleFlow = cancel;

    server.on("error", () => {
      finish(new Error("Không thể khởi tạo cổng phản hồi đăng nhập Google trên máy."));
    });

    server.listen(0, "127.0.0.1", () => {
      if (settled) return;
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      if (!port) {
        finish(new Error("Không thể khởi tạo cổng phản hồi đăng nhập Google trên máy."));
        return;
      }
      const redirectUri = `http://127.0.0.1:${port}${oauthCallbackPath}`;
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", trimmedClientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("scope", "openid email profile");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("nonce", trimmedNonce);
      authUrl.searchParams.set("code_challenge", codeChallenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("prompt", "select_account");

      timeoutHandle = setTimeout(() => {
        finish(new Error("Hết thời gian chờ đăng nhập Google. Vui lòng thử lại."));
      }, oauthTimeoutMs);

      void shell.openExternal(authUrl.toString()).catch(() => {
        finish(new Error("Không thể mở trình duyệt để đăng nhập Google."));
      });
    });
  });
}

app.whenReady().then(() => {
  const distDir = path.join(app.getAppPath(), "dist");

  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    if (url.host !== "smart-recruitment") {
      return new Response("Not found", { status: 404 });
    }
    if (url.pathname.startsWith("/api/")) {
      return forwardApiRequest(request, url);
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response("Not found", { status: 404 });
    }

    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { return new Response("Bad path", { status: 400 }); }

    const candidate = path.resolve(distDir, `.${pathname}`);
    const relative = path.relative(distDir, candidate);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return new Response("Bad path", { status: 400 });
    }

    const file = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : path.join(distDir, "index.html");
    return net.fetch(pathToFileURL(file).toString());
  });

  ipcMain.handle("auth:google-sign-in", (event, payload) => {
    const senderUrl = event.senderFrame?.url || "";
    if (!senderUrl.startsWith(`${appOrigin}/`)) {
      return Promise.reject(new Error("Forbidden"));
    }
    return startDesktopGoogleSignIn(payload?.clientId, payload?.nonce);
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: "Smart Recruitment",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const destination = new URL(url);
    if (destination.protocol !== "app:" || destination.host !== "smart-recruitment") event.preventDefault();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    if (cancelPendingGoogleFlow) cancelPendingGoogleFlow(new Error("Ứng dụng đã đóng."));
  });
  void mainWindow.loadURL(`${appOrigin}/`);
});

app.on("before-quit", () => {
  if (cancelPendingGoogleFlow) cancelPendingGoogleFlow(new Error("Ứng dụng đang thoát."));
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
