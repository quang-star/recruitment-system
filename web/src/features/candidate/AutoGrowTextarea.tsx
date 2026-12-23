import { useCallback, useEffect, useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";
import { cn } from "../../shared/ui";

export type AutoGrowTextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  maxAutoHeight?: number;
};

/**
 * Textarea that automatically grows with content up to `maxAutoHeight` px,
 * falling back to native `rows` sizing when layout metrics are unavailable (e.g. jsdom).
 */
export function AutoGrowTextarea({
  className,
  rows = 4,
  maxAutoHeight = 360,
  value,
  ...props
}: AutoGrowTextareaProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = useCallback(() => {
    const el = ref.current;
    if (!el) return;

    el.style.height = "auto";
    if (el.scrollHeight <= 0) {
      el.style.height = "";
      el.style.overflowY = "";
      return;
    }

    const styles = window.getComputedStyle(el);
    const borderTop = Number.parseFloat(styles.borderTopWidth) || 0;
    const borderBottom = Number.parseFloat(styles.borderBottomWidth) || 0;
    const borderY = borderTop + borderBottom > 0 ? borderTop + borderBottom : 2;
    const desired = el.scrollHeight + borderY;
    const clamped = Math.min(desired, maxAutoHeight);

    el.style.height = `${clamped}px`;
    el.style.overflowY = desired > maxAutoHeight ? "auto" : "hidden";
  }, [maxAutoHeight]);

  useLayoutEffect(() => {
    syncHeight();
  }, [value, syncHeight]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    let prevWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth !== prevWidth) {
        prevWidth = nextWidth;
        syncHeight();
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [syncHeight]);

  return (
    <textarea
      ref={ref}
      rows={rows}
      value={value}
      className={cn("resize-y thin-scrollbar", className)}
      {...props}
    />
  );
}
