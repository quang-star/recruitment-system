import { useEffect, useMemo, useRef, useState } from "react";
import { fromServerDraft, type CvDocument, type CvDraftRecord } from "./cv-builder/cvDocument";
import { CvLivePreview } from "./cv-builder/CvLivePreview";

type Props = {
  draft: CvDraftRecord;
  size?: "card" | "compact";
};

const PREVIEW_CANVAS_WIDTH = 560;

/** Scaled A4 live preview thumbnail for a saved CV Builder draft. */
export function CvDraftThumbnail({ draft, size = "card" }: Props) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const compact = size === "compact";
  const [scale, setScale] = useState(compact ? 0.11 : 0.44);

  useEffect(() => {
    const node = frameRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const width = node.clientWidth;
      if (width > 0) setScale(width / PREVIEW_CANVAS_WIDTH);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const doc = useMemo<CvDocument | null>(() => {
    try {
      return fromServerDraft(draft);
    } catch {
      return null;
    }
  }, [draft]);

  if (!doc) {
    return (
      <div
        ref={frameRef}
        aria-hidden="true"
        className={`relative flex h-full w-full flex-col justify-between bg-white pointer-events-none select-none ${
          compact ? "p-2" : "p-5"
        }`}
      >
        <span
          className="absolute inset-x-0 top-0 h-1.5"
          style={{ backgroundColor: draft.accentColor || "#00b14f" }}
        />
        <div className="space-y-2 pt-2">
          <div className={`rounded bg-slate-200 ${compact ? "h-1.5 w-8" : "h-3 w-36"}`} />
          <div className={`rounded bg-slate-100 ${compact ? "h-1 w-6" : "h-2 w-24"}`} />
          <div className="h-px w-full bg-slate-100" />
          <div className={`rounded bg-slate-100 ${compact ? "h-1 w-full" : "h-2 w-full"}`} />
          <div className={`rounded bg-slate-100 ${compact ? "h-1 w-4/5" : "h-2 w-4/5"}`} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={frameRef}
      aria-hidden="true"
      className="relative h-full w-full overflow-hidden bg-white pointer-events-none select-none"
    >
      <div
        style={{
          width: `${PREVIEW_CANVAS_WIDTH}px`,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
        className="absolute top-0 left-0"
      >
        <CvLivePreview doc={doc} />
      </div>
    </div>
  );
}
