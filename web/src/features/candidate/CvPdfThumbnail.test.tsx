import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiDownload } from "../../shared/api/client";
import { clearCvThumbnailCache, CvPdfThumbnail, evictCvThumbnail } from "./CvPdfThumbnail";

const destroyMock = vi.fn(async () => {});
const taskDestroyMock = vi.fn(async () => {});
const renderMock = vi.fn(() => ({ promise: Promise.resolve() }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
        render: renderMock,
      })),
      destroy: destroyMock,
    }),
    destroy: taskDestroyMock,
  })),
}));

vi.mock("./cv-builder/pdfExtract", () => ({
  ensurePdfJsWorker: vi.fn(),
}));

vi.mock("../../shared/api/client", async (original) => ({
  ...(await original<typeof import("../../shared/api/client")>()),
  apiDownload: vi.fn(),
}));

describe("CvPdfThumbnail", () => {
  let observerCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    clearCvThumbnailCache();
    observerCallbacks = [];
    vi.clearAllMocks();

    vi.stubGlobal(
      "IntersectionObserver",
      class MockIntersectionObserver {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          observerCallbacks.push(callback);
        }
        observe = vi.fn();
        disconnect = vi.fn();
        unobserve = vi.fn();
      },
    );

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      fillStyle: "",
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/jpeg;base64,syntheticThumb==",
    );

    vi.mocked(apiDownload).mockResolvedValue({
      blob: {
        arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]).buffer,
      } as unknown as Blob,
      filename: "cv.pdf",
    });
  });

  afterEach(() => {
    clearCvThumbnailCache();
    globalThis.IntersectionObserver = originalIntersectionObserver;
    vi.restoreAllMocks();
  });

  function triggerIntersection() {
    act(() => {
      observerCallbacks.forEach((cb) => cb([{ isIntersecting: true }]));
    });
  }

  it("lazily downloads PDF page 1 on intersection, renders JPEG thumbnail, and reuses LRU cache", async () => {
    const first = render(
      <CvPdfThumbnail
        cvId="cv-1"
        cvVersionId="ver-1"
        accessToken="tok"
        userId="u-1"
        title="Backend CV"
        originalFilename="cv.pdf"
        processingStatus="CONFIRMED"
      />,
    );

    expect(apiDownload).not.toHaveBeenCalled();
    triggerIntersection();

    await waitFor(() => {
      const img = first.container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toBe("data:image/jpeg;base64,syntheticThumb==");
    });
    expect(apiDownload).toHaveBeenCalledTimes(1);
    expect(apiDownload).toHaveBeenCalledWith(
      "/api/v2/cvs/cv-1/file?cvVersionId=ver-1",
      expect.objectContaining({ accessToken: "tok" }),
    );
    expect(destroyMock).toHaveBeenCalled();

    first.unmount();

    // Remounting the same version hits the in-memory cache without re-fetching.
    const second = render(
      <CvPdfThumbnail
        cvId="cv-1"
        cvVersionId="ver-1"
        accessToken="tok"
        userId="u-1"
        title="Backend CV"
        originalFilename="cv.pdf"
        processingStatus="CONFIRMED"
      />,
    );
    expect(second.container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,syntheticThumb==",
    );
    expect(apiDownload).toHaveBeenCalledTimes(1);

    second.unmount();
    evictCvThumbnail("cv-1");

    const third = render(
      <CvPdfThumbnail
        cvId="cv-1"
        cvVersionId="ver-1"
        accessToken="tok"
        userId="u-1"
        title="Backend CV"
        originalFilename="cv.pdf"
        processingStatus="CONFIRMED"
      />,
    );
    expect(third.container.querySelector("img")).toBeNull();
    triggerIntersection();
    await waitFor(() => expect(apiDownload).toHaveBeenCalledTimes(2));
  });

  it("skips download for FAILED or REJECTED CVs", () => {
    const { container } = render(
      <CvPdfThumbnail
        cvId="cv-bad"
        cvVersionId="ver-bad"
        accessToken="tok"
        userId="u-1"
        title="Bad CV"
        originalFilename="bad.pdf"
        processingStatus="FAILED"
      />,
    );

    triggerIntersection();
    expect(apiDownload).not.toHaveBeenCalled();
    expect(container.querySelector("img")).toBeNull();
  });

  it("falls back cleanly to silhouette when PDF download fails", async () => {
    vi.mocked(apiDownload).mockRejectedValueOnce(new Error("network failure"));

    const { container } = render(
      <CvPdfThumbnail
        cvId="cv-err"
        cvVersionId="ver-err"
        accessToken="tok"
        userId="u-1"
        title="Err CV"
        originalFilename="err.pdf"
        processingStatus="PARSED"
      />,
    );

    triggerIntersection();

    await waitFor(() => expect(apiDownload).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector(".animate-pulse")).toBeNull();
    });
  });
});
