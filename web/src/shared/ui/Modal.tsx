import { ReactNode, useId } from "react";
import { useModalFocus } from "../components/useModalFocus";
import { cn } from "./cn";

export type ModalSize = "sm" | "md" | "lg" | "xl" | "full";

const sizeClasses: Record<ModalSize, string> = {
  sm: "max-w-md",
  md: "max-w-xl",
  lg: "max-w-3xl",
  xl: "max-w-[74rem]",
  full: "max-w-[100rem] h-[92dvh]"
};

type ModalProps = {
  open: boolean;
  onClose: () => void;
  title?: string;
  eyebrow?: string;
  description?: string;
  size?: ModalSize;
  closeDisabled?: boolean;
  closeLabel?: string;
  className?: string;
  titleId?: string;
  children: ReactNode;
};

/** Accessible dialog wrapper with Escape handling, focus trap, and backdrop dismissal. */
export function Modal({
  open,
  onClose,
  title,
  eyebrow,
  description,
  size = "md",
  closeDisabled = false,
  closeLabel = "Đóng",
  className,
  titleId: providedTitleId,
  children
}: ModalProps) {
  const generatedId = useId();
  const titleId = providedTitleId ?? generatedId;
  const handleClose = () => {
    if (!closeDisabled) onClose();
  };
  const dialogRef = useModalFocus<HTMLElement>(open, handleClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-2 sm:p-4 overflow-y-auto"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description && (title || eyebrow) ? generatedId + "-description" : undefined}
        className={cn(
          "relative w-full min-w-0 bg-surface border border-border-subtle rounded-lg shadow-dialog p-4 sm:p-6 text-ink-900 outline-none flex flex-col max-h-[calc(100dvh-1rem)] sm:max-h-[92dvh]",
          sizeClasses[size],
          className
        )}
      >
        {(title || eyebrow) && (
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-border-subtle shrink-0 max-h-[35dvh] overflow-y-auto">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              {eyebrow && (
                <p className="text-xs font-medium text-ink-600 m-0 mb-1">
                  {eyebrow}
                </p>
              )}
              {title && (
                <h2 id={titleId} className="text-lg font-bold text-ink-900 m-0 leading-snug">
                  {title}
                </h2>
              )}
              {description && <p id={generatedId + "-description"} className="text-sm text-ink-600 mt-1 mb-0">{description}</p>}
            </div>
            <button
              type="button"
              aria-label={closeLabel}
              disabled={closeDisabled}
              onClick={handleClose}
              className="sticky top-0 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-white text-xl text-ink-600 hover:bg-slate-100 hover:text-ink-900 disabled:opacity-50 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">{children}</div>
      </section>
    </div>
  );
}
