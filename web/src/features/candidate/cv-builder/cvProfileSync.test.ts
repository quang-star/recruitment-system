import { beforeEach, expect, it, vi } from "vitest";
import { ApiClientError, apiRequest } from "../../../shared/api/client";
import type { AuthSession } from "../../../shared/auth/session";
import type { CandidateProfile } from "../CandidateProfilePage";
import { createCvDocument } from "./cvDocument";
import {
  buildProfilePayloadFromCv,
  formatCvLinks,
  normalizeHttpUrlForProfile,
  parseCvLinks,
  stripRichTextToPlain,
  syncCvToCandidateProfile,
} from "./cvProfileSync";

vi.mock("../../../shared/api/client", async original => ({
  ...await original<typeof import("../../../shared/api/client")>(),
  apiRequest: vi.fn(),
  apiDownload: vi.fn(),
}));

const session = { userId: "100", accessToken: "synthetic-token" } as AuthSession;

beforeEach(() => {
  vi.clearAllMocks();
});

it("parses and formats multiline LinkedIn, GitHub, Portfolio, and extra links cleanly", () => {
  const raw = "https://github.com/dev-an\nhttps://linkedin.com/in/minh-an\nhttps://an.dev\nhttps://blog.an.dev";
  const parsed = parseCvLinks(raw);
  expect(parsed).toEqual({
    linkedin: "https://linkedin.com/in/minh-an",
    github: "https://github.com/dev-an",
    portfolio: "https://an.dev",
    other: "https://blog.an.dev",
  });
  expect(formatCvLinks(parsed)).toBe(
    "https://linkedin.com/in/minh-an\nhttps://github.com/dev-an\nhttps://an.dev\nhttps://blog.an.dev",
  );
  expect(parseCvLinks("linkedin.com/in/an · github.com/an")).toEqual({
    linkedin: "linkedin.com/in/an",
    github: "github.com/an",
    portfolio: "",
    other: "",
  });
});

it("normalizes bare domains and rejects unsafe or oversized URLs for profile sync", () => {
  expect(normalizeHttpUrlForProfile("linkedin.com/in/nguyen-an")).toBe("https://linkedin.com/in/nguyen-an");
  expect(normalizeHttpUrlForProfile("http://localhost:3000/cv")).toBe("http://localhost:3000/cv");
  expect(normalizeHttpUrlForProfile("javascript:alert(1)")).toBeNull();
  expect(normalizeHttpUrlForProfile("ftp://example.com/file")).toBeNull();
  expect(normalizeHttpUrlForProfile("   ")).toBeNull();
  expect(normalizeHttpUrlForProfile(`https://example.com/${"a".repeat(300)}`)).toBeNull();
});

it("strips bold and italic markdown markers while preserving bullets and lines", () => {
  expect(stripRichTextToPlain("• **Backend** & *Frontend* engineer\n2+ years")).toBe(
    "• Backend & Frontend engineer\n2+ years",
  );
});

it("validates required displayName and email format when building profile payload", () => {
  const blank = createCvDocument();
  expect(() => buildProfilePayloadFromCv(blank, null)).toThrow(/Họ và tên/);

  const badEmail = { ...createCvDocument(), fullName: "Nguyễn An", email: "not-an-email" };
  expect(() => buildProfilePayloadFromCv(badEmail, null)).toThrow(/Email liên hệ/);

  const valid = {
    ...createCvDocument(),
    fullName: "Nguyễn Minh An",
    headline: "Backend Engineer",
    email: "an@example.invalid",
    phone: "0901234567",
    location: "Hà Nội",
    links: "linkedin.com/in/an\nhttps://github.com/an\nhttps://an.dev",
    introduction: "**5 năm** phát triển Java.",
  };
  const existing = {
    candidateProfileId: "1",
    userId: "100",
    displayName: "Cũ",
    headline: null,
    locationText: null,
    visibility: "PRIVATE",
    version: 4,
    phoneNumber: null,
    contactEmail: null,
    linkedinUrl: null,
    githubUrl: null,
    portfolioUrl: null,
    avatarUrl: "/api/v2/candidates/me/avatar/123",
    bio: null,
  } as CandidateProfile;

  expect(buildProfilePayloadFromCv(valid, existing)).toEqual({
    displayName: "Nguyễn Minh An",
    headline: "Backend Engineer",
    locationText: "Hà Nội",
    visibility: "PRIVATE",
    version: 4,
    phoneNumber: "0901234567",
    contactEmail: "an@example.invalid",
    linkedinUrl: "https://linkedin.com/in/an",
    githubUrl: "https://github.com/an",
    portfolioUrl: "https://an.dev/",
    avatarUrl: "/api/v2/candidates/me/avatar/123",
    bio: "5 năm phát triển Java.",
  });
});

it("syncs CV fields and optional avatar back to candidate profile, including creating on 404", async () => {
  const doc = {
    ...createCvDocument(),
    fullName: "Nguyễn Minh An",
    headline: "Fullstack",
    email: "an@example.invalid",
    photoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };
  const savedProfile = {
    candidateProfileId: "1",
    userId: "100",
    displayName: "Nguyễn Minh An",
    headline: "Fullstack",
    locationText: null,
    visibility: "APPLICATION_ONLY",
    version: 0,
    phoneNumber: null,
    contactEmail: "an@example.invalid",
    linkedinUrl: null,
    githubUrl: null,
    portfolioUrl: null,
    avatarUrl: null,
    bio: null,
  } as CandidateProfile;
  const withAvatar = {
    ...savedProfile,
    version: 1,
    avatarUrl: "/api/v2/candidates/me/avatar/999",
  };

  vi.mocked(apiRequest)
    .mockRejectedValueOnce(
      new ApiClientError(404, {
        code: "CANDIDATE_PROFILE_NOT_FOUND",
        message: "Not found",
        details: {},
        correlationId: "c1",
        timestamp: "2026-11-18T00:00:00Z",
      }),
    )
    .mockResolvedValueOnce(savedProfile)
    .mockResolvedValueOnce(withAvatar);

  const result = await syncCvToCandidateProfile(doc, session, { syncAvatar: true });
  expect(result).toEqual(withAvatar);

  expect(apiRequest).toHaveBeenNthCalledWith(
    2,
    "/api/v2/candidates/me",
    expect.objectContaining({
      method: "PUT",
      body: expect.stringContaining('"version":null'),
    }),
  );
  const avatarCall = vi.mocked(apiRequest).mock.calls[2];
  expect(avatarCall[0]).toBe("/api/v2/candidates/me/avatar?version=0");
  expect(avatarCall[1]?.method).toBe("POST");
  expect((avatarCall[1]?.body as FormData).get("file")).toBeInstanceOf(File);
});
