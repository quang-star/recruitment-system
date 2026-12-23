import { ApiClientError, apiDownload, apiRequest } from "../../../shared/api/client";
import type { AuthSession } from "../../../shared/auth/session";
import type { CandidateProfile } from "../CandidateProfilePage";
import { isSafeCvPhotoDataUrl, type CvDocument } from "./cvDocument";
import { parseInlineRuns } from "./cvRichText";

export type ParsedCvLinks = {
  linkedin: string;
  github: string;
  portfolio: string;
  other: string;
};

const LINKEDIN_HOST_RE = /(?:^|\/|\.)linkedin\.com(?:\/|$)/i;
const GITHUB_HOST_RE = /(?:^|\/|\.)github\.com(?:\/|$)/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

export function parseCvLinks(raw: string): ParsedCvLinks {
  const result: ParsedCvLinks = { linkedin: "", github: "", portfolio: "", other: "" };
  if (!raw || !raw.trim()) return result;

  const lines = raw.includes("\n") || raw.includes("\r")
    ? raw.split(/\r?\n/)
    : raw.split(/\s+·\s+/);

  const extra: string[] = [];
  for (const item of lines) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!result.linkedin && LINKEDIN_HOST_RE.test(trimmed)) {
      result.linkedin = trimmed;
    } else if (!result.github && GITHUB_HOST_RE.test(trimmed)) {
      result.github = trimmed;
    } else if (!result.portfolio) {
      result.portfolio = trimmed;
    } else {
      extra.push(trimmed);
    }
  }
  result.other = extra.join("\n");
  return result;
}

export function formatCvLinks(parts: ParsedCvLinks): string {
  const items: string[] = [];
  if (parts.linkedin.trim()) items.push(parts.linkedin.trim());
  if (parts.github.trim()) items.push(parts.github.trim());
  if (parts.portfolio.trim()) items.push(parts.portfolio.trim());
  if (parts.other.trim()) {
    for (const line of parts.other.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) items.push(trimmed);
    }
  }
  return items.join("\n");
}

export function normalizeHttpUrlForProfile(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/\s/.test(trimmed)) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : trimmed.includes(".")
      ? `https://${trimmed}`
      : "";
  if (!candidate || candidate.length > 300) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (!parsed.hostname || (!parsed.hostname.includes(".") && parsed.hostname !== "localhost")) return null;
    const normalized = parsed.toString();
    return normalized.length <= 300 ? normalized : null;
  } catch {
    return null;
  }
}

export function stripRichTextToPlain(raw: string): string {
  if (!raw) return "";
  return raw
    .split(/\r?\n/)
    .map(line =>
      parseInlineRuns(line)
        .map(run => run.text)
        .join(""),
    )
    .join("\n");
}

function drawCenteredSquareAvatar(img: HTMLImageElement): string {
  if (typeof document === "undefined") return "";
  const size = 240;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return "";
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return "";
  const minSide = Math.min(w, h);
  const sx = Math.max(0, (w - minSide) / 2);
  const sy = Math.max(0, (h - minSide) / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

  const primary = canvas.toDataURL("image/jpeg", 0.85);
  if (isSafeCvPhotoDataUrl(primary)) return primary;
  const compressed = canvas.toDataURL("image/jpeg", 0.68);
  return isSafeCvPhotoDataUrl(compressed) ? compressed : "";
}

function loadImage(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = src;
  });
}

export async function blobToSafeCvPhotoDataUrl(blob: Blob): Promise<string> {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function" || typeof Image === "undefined") {
    return "";
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImage(objectUrl);
    return drawCenteredSquareAvatar(img);
  } catch {
    return "";
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function fetchProfileAvatarAsDataUrl(
  profile: CandidateProfile,
  accessToken: string,
  signal?: AbortSignal,
): Promise<string> {
  const avatarUrl = profile.avatarUrl?.trim();
  if (!avatarUrl) return "";

  if (avatarUrl.startsWith("/api/v2/candidates/me/avatar/")) {
    try {
      const { blob } = await apiDownload(avatarUrl, {
        accessToken,
        signal,
        headers: { Accept: "image/png" },
      });
      if (signal?.aborted) return "";
      return await blobToSafeCvPhotoDataUrl(blob);
    } catch {
      return "";
    }
  }

  try {
    const parsed = new URL(avatarUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (typeof Image === "undefined") return "";
    const img = await loadImage(parsed.toString(), "anonymous");
    if (signal?.aborted) return "";
    return drawCenteredSquareAvatar(img);
  } catch {
    return "";
  }
}

export function dataUrlToAvatarFile(dataUrl: string, filename = "cv-avatar"): File {
  const match = dataUrl.match(DATA_URL_RE);
  if (!match) {
    throw new Error("Ảnh đại diện không hợp lệ.");
  }
  const mime = match[1];
  const base64 = match[2];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const resolvedName = /\.[a-z0-9]+$/i.test(filename) ? filename : `${filename}.${ext}`;
  return new File([bytes], resolvedName, { type: mime });
}

async function toSupportedAvatarUploadFile(dataUrl: string): Promise<File> {
  const file = dataUrlToAvatarFile(dataUrl, "cv-avatar");
  if (file.type !== "image/webp") return file;
  if (typeof Image === "undefined") return file;
  const img = await loadImage(dataUrl);
  const converted = drawCenteredSquareAvatar(img);
  if (!converted) {
    throw new Error("Không thể chuyển đổi ảnh WebP sang JPEG để lưu về Hồ sơ.");
  }
  return dataUrlToAvatarFile(converted, "cv-avatar.jpg");
}

export function buildProfilePayloadFromCv(doc: CvDocument, currentProfile: CandidateProfile | null) {
  const displayName = doc.fullName.trim();
  if (!displayName) {
    throw new Error("Vui lòng nhập Họ và tên trên CV trước khi đồng bộ về Hồ sơ.");
  }
  const email = doc.email.trim();
  if (email && !EMAIL_RE.test(email)) {
    throw new Error("Email liên hệ chưa đúng định dạng.");
  }
  const parsedLinks = parseCvLinks(doc.links);
  const bioPlain = stripRichTextToPlain(doc.introduction).trim();

  return {
    displayName: displayName.slice(0, 120),
    headline: doc.headline.trim().slice(0, 200) || null,
    locationText: doc.location.trim().slice(0, 160) || null,
    visibility: currentProfile?.visibility ?? ("APPLICATION_ONLY" as const),
    version: currentProfile ? currentProfile.version : null,
    phoneNumber: doc.phone.trim().slice(0, 30) || null,
    contactEmail: email.slice(0, 255) || null,
    linkedinUrl: normalizeHttpUrlForProfile(parsedLinks.linkedin),
    githubUrl: normalizeHttpUrlForProfile(parsedLinks.github),
    portfolioUrl: normalizeHttpUrlForProfile(parsedLinks.portfolio),
    avatarUrl: currentProfile?.avatarUrl ?? null,
    bio: bioPlain.slice(0, 2000) || null,
  };
}

export async function syncCvToCandidateProfile(
  doc: CvDocument,
  session: AuthSession,
  options: { syncAvatar: boolean; signal?: AbortSignal },
): Promise<CandidateProfile> {
  let currentProfile: CandidateProfile | null = null;
  try {
    currentProfile = await apiRequest<CandidateProfile>("/api/v2/candidates/me", {
      accessToken: session.accessToken,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 404) {
      currentProfile = null;
    } else {
      throw err;
    }
  }

  const payload = buildProfilePayloadFromCv(doc, currentProfile);
  const savedProfile = await apiRequest<CandidateProfile>("/api/v2/candidates/me", {
    method: "PUT",
    accessToken: session.accessToken,
    body: JSON.stringify(payload),
    signal: options.signal,
  });

  if (options.syncAvatar && doc.photoDataUrl && isSafeCvPhotoDataUrl(doc.photoDataUrl)) {
    const file = await toSupportedAvatarUploadFile(doc.photoDataUrl);
    const body = new FormData();
    body.append("file", file);
    return apiRequest<CandidateProfile>(`/api/v2/candidates/me/avatar?version=${savedProfile.version}`, {
      method: "POST",
      accessToken: session.accessToken,
      body,
      signal: options.signal,
    });
  }

  return savedProfile;
}
