import { useEffect, useRef, useState } from "react";
import type * as pdfjsTypes from "pdfjs-dist";
import { apiDownload } from "../../shared/api/client";
import { loadSession, subscribeSession } from "../../shared/auth/session";
import { CvIcon } from "../../shared/components/Icon";

type Props = {
  cvId: string;
  cvVersionId: string;
  accessToken: string;
  userId?: string;
  title: string;
  originalFilename: string;
  processingStatus: string;
  size?: "card" | "compact";
};

type RenderPhase = "idle" | "loading" | "ready" | "fallback";

const MAX_CACHE_ENTRIES = 24;
const MAX_CONCURRENT_RENDERS = 2;

const thumbnailCache = new Map<string, string>();
let lastSessionUserId: string | null = loadSession()?.userId ?? null;
let activeRenderCount = 0;
const renderWaiters: Array<() => void> = [];

subscribeSession(() => {
  const current = loadSession();
  if (!current || current.userId !== lastSessionUserId) {
    thumbnailCache.clear();
    lastSessionUserId = current?.userId ?? null;
  }
});

function buildCacheKey(userId: string | undefined, cvId: string, cvVersionId: string): string {
  return `${userId ?? "anon"}:${cvId}:${cvVersionId}`;
}

function getCachedThumbnail(key: string): string | null {
  const value = thumbnailCache.get(key);
  if (!value) return null;
  // Refresh LRU recency.
  thumbnailCache.delete(key);
  thumbnailCache.set(key, value);
  return value;
}

function setCachedThumbnail(key: string, dataUrl: string): void {
  if (thumbnailCache.has(key)) {
    thumbnailCache.delete(key);
  } else if (thumbnailCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = thumbnailCache.keys().next().value;
    if (oldest !== undefined) thumbnailCache.delete(oldest);
  }
  thumbnailCache.set(key, dataUrl);
}

/** Evict cached page-1 thumbnail entries belonging to a deleted or replaced CV. */
export function evictCvThumbnail(cvId: string): void {
  const token = `:${cvId}:`;
  for (const key of Array.from(thumbnailCache.keys())) {
    if (key.includes(token)) {
      thumbnailCache.delete(key);
    }
  }
}

/** Clear all in-memory PDF thumbnail data URLs. */
export function clearCvThumbnailCache(): void {
  thumbnailCache.clear();
}

function acquireRenderSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  if (activeRenderCount < MAX_CONCURRENT_RENDERS) {
    activeRenderCount += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = renderWaiters.indexOf(wake);
      if (idx !== -1) renderWaiters.splice(idx, 1);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const wake = () => {
      signal.removeEventListener("abort", onAbort);
      activeRenderCount += 1;
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    renderWaiters.push(wake);
  });
}

function releaseRenderSlot(): void {
  activeRenderCount = Math.max(0, activeRenderCount - 1);
  const next = renderWaiters.shift();
  if (next) next();
}

function PaperSilhouette({
  compact,
  failed,
  loading,
}: {
  compact: boolean;
  failed: boolean;
  loading: boolean;
}) {
  if (loading) {
    return (
      <div
        aria-hidden="true"
        className={`flex h-full w-full flex-col justify-between bg-white ${compact ? "p-2" : "p-5"}`}
      >
        <div className={`space-y-3 ${compact ? "space-y-1.5" : "space-y-3.5"}`}>
          <div className="flex flex-col items-center gap-1.5 pt-1">
            <div className={`animate-pulse rounded bg-slate-200 ${compact ? "h-2 w-8" : "h-3.5 w-32"}`} />
            <div className={`animate-pulse rounded bg-slate-100 ${compact ? "h-1.5 w-10" : "h-2.5 w-44"}`} />
          </div>
          <div className="h-px w-full bg-slate-100" />
          <div className="space-y-1.5">
            <div className={`animate-pulse rounded bg-slate-200/80 ${compact ? "h-1.5 w-6" : "h-2.5 w-20"}`} />
            <div className={`animate-pulse rounded bg-slate-100 ${compact ? "h-1 w-full" : "h-2 w-full"}`} />
            <div className={`animate-pulse rounded bg-slate-100 ${compact ? "h-1 w-5/6" : "h-2 w-5/6"}`} />
            {!compact && <div className="h-2 w-2/3 animate-pulse rounded bg-slate-100" />}
          </div>
          {!compact && (
            <div className="space-y-1.5 pt-1">
              <div className="h-2.5 w-24 animate-pulse rounded bg-slate-200/80" />
              <div className="h-2 w-full animate-pulse rounded bg-slate-100" />
              <div className="h-2 w-11/12 animate-pulse rounded bg-slate-100" />
              <div className="h-2 w-3/4 animate-pulse rounded bg-slate-100" />
            </div>
          )}
        </div>
        {!compact && (
          <div className="space-y-1.5 pb-2">
            <div className="h-2.5 w-20 animate-pulse rounded bg-slate-200/80" />
            <div className="h-2 w-4/5 animate-pulse rounded bg-slate-100" />
            <div className="h-2 w-3/5 animate-pulse rounded bg-slate-100" />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`relative flex h-full w-full flex-col justify-between bg-gradient-to-b from-white to-slate-50/90 ${
        compact ? "p-2" : "p-5"
      }`}
    >
      {failed && <span className="absolute inset-x-0 top-0 h-1 bg-rose-400/80" />}
      <div className={compact ? "space-y-1.5" : "space-y-3"}>
        <div className="flex items-center justify-between gap-2">
          <div className={`flex items-center gap-1.5 ${compact ? "gap-1" : ""}`}>
            <span
              className={`inline-flex items-center justify-center rounded-md border ${
                failed
                  ? "border-rose-200 bg-rose-50 text-rose-600"
                  : "border-brand-200 bg-brand-50 text-brand-700"
              } ${compact ? "h-5 w-5" : "h-7 w-7"}`}
            >
              <CvIcon size={compact ? 11 : 14} />
            </span>
            {!compact && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-ink-600">
                PDF
              </span>
            )}
          </div>
        </div>
        <div className="space-y-1.5 pt-1">
          <div className={`rounded bg-slate-200/90 ${compact ? "h-1.5 w-9" : "h-3 w-3/5"}`} />
          <div className={`rounded bg-slate-200/60 ${compact ? "h-1 w-7" : "h-2 w-2/5"}`} />
        </div>
        <div className="h-px w-full bg-slate-200/70" />
        <div className="space-y-1.5">
          <div className={`rounded bg-slate-200/65 ${compact ? "h-1 w-full" : "h-2 w-full"}`} />
          <div className={`rounded bg-slate-200/50 ${compact ? "h-1 w-4/5" : "h-2 w-5/6"}`} />
          {!compact && <div className="h-2 w-2/3 rounded bg-slate-200/45" />}
        </div>
      </div>

      {!compact && (
        <div className="space-y-1.5 pb-1">
          <div className="h-2 w-1/3 rounded bg-slate-200/70" />
          <div className="h-2 w-full rounded bg-slate-200/45" />
          <div className="h-2 w-4/5 rounded bg-slate-200/40" />
        </div>
      )}
    </div>
  );
}

/** Lazy-loaded page-1 PDF preview thumbnail backed by a session-scoped LRU memory cache. */
export function CvPdfThumbnail({
  cvId,
  cvVersionId,
  accessToken,
  userId,
  processingStatus,
  size = "card",
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isFailed = processingStatus === "FAILED" || processingStatus === "REJECTED";
  const compact = size === "compact";
  const cacheKey = buildCacheKey(userId, cvId, cvVersionId);
  const cached = getCachedThumbnail(cacheKey);
  const canObserve = typeof IntersectionObserver !== "undefined";

  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(() => cached);
  const [phase, setPhase] = useState<RenderPhase>(() => {
    if (cached) return "ready";
    if (isFailed || !canObserve) return "fallback";
    return "idle";
  });
  const [inView, setInView] = useState(() => Boolean(cached));

  useEffect(() => {
    const hit = getCachedThumbnail(cacheKey);
    if (hit) {
      setThumbnailUrl(hit);
      setPhase("ready");
      setInView(true);
      return;
    }
    setThumbnailUrl(null);
    if (isFailed || !canObserve) {
      setPhase("fallback");
      setInView(false);
      return;
    }
    setPhase("idle");
    setInView(false);
  }, [cacheKey, canObserve, isFailed]);

  useEffect(() => {
    if (inView || isFailed || !canObserve) return;
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canObserve, inView, isFailed]);

  useEffect(() => {
    if (!inView || isFailed || !canObserve || !accessToken) return;
    const existing = getCachedThumbnail(cacheKey);
    if (existing) {
      setThumbnailUrl(existing);
      setPhase("ready");
      return;
    }

    const controller = new AbortController();
    let loadingTask: pdfjsTypes.PDFDocumentLoadingTask | null = null;
    let renderTask: pdfjsTypes.RenderTask | null = null;
    let pdfInstance: pdfjsTypes.PDFDocumentProxy | null = null;
    let slotHeld = false;

    setPhase("loading");

    void (async () => {
      try {
        await acquireRenderSlot(controller.signal);
        slotHeld = true;
        if (controller.signal.aborted) return;

        const { blob } = await apiDownload(
          `/api/v2/cvs/${encodeURIComponent(cvId)}/file?cvVersionId=${encodeURIComponent(cvVersionId)}`,
          { accessToken, signal: controller.signal },
        );
        if (controller.signal.aborted) return;

        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (controller.signal.aborted || bytes.length === 0) {
          if (!controller.signal.aborted) setPhase("fallback");
          return;
        }

        const [pdfjsLib, { ensurePdfJsWorker }] = await Promise.all([
          import("pdfjs-dist"),
          import("./cv-builder/pdfExtract"),
        ]);
        if (controller.signal.aborted) return;
        ensurePdfJsWorker();

        loadingTask = pdfjsLib.getDocument({ data: bytes });
        pdfInstance = await loadingTask.promise;
        if (controller.signal.aborted) return;

        const page = await pdfInstance.getPage(1);
        if (controller.signal.aborted) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = compact ? 280 : 560;
        const scale = Math.min(2, Math.max(0.5, targetWidth / Math.max(baseViewport.width, 1)));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          setPhase("fallback");
          return;
        }
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        await renderTask.promise;
        if (controller.signal.aborted) return;

        const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
        if (!dataUrl || !dataUrl.startsWith("data:image/")) {
          setPhase("fallback");
          return;
        }

        setCachedThumbnail(cacheKey, dataUrl);
        setThumbnailUrl(dataUrl);
        setPhase("ready");
      } catch {
        if (!controller.signal.aborted) {
          setPhase("fallback");
        }
      } finally {
        await pdfInstance?.destroy?.()?.catch?.(() => {});
        await loadingTask?.destroy?.()?.catch?.(() => {});
        if (slotHeld) releaseRenderSlot();
      }
    })();

    return () => {
      controller.abort();
      renderTask?.cancel?.();
      void loadingTask?.destroy?.()?.catch?.(() => {});
    };
  }, [accessToken, cacheKey, canObserve, compact, cvId, cvVersionId, inView, isFailed]);

  return (
    <div ref={containerRef} className="h-full w-full overflow-hidden bg-white select-none">
      {phase === "ready" && thumbnailUrl ? (
        <img
          src={thumbnailUrl}
          alt=""
          aria-hidden="true"
          className="h-full w-full bg-white object-cover object-top"
        />
      ) : (
        <PaperSilhouette
          compact={compact}
          failed={isFailed}
          loading={phase === "loading" || phase === "idle"}
        />
      )}
    </div>
  );
}
