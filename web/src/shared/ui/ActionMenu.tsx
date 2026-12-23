import { useEffect, useId, useRef, useState } from "react";
import { cn } from "./cn";

export type ActionMenuItem = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
};

/** Compact overflow menu button (⋯) grouping secondary or destructive row actions. */
export function ActionMenu({
  label = "Thao tác khác",
  items,
  align = "right",
  placement = "bottom",
  triggerClassName,
  onOpenChange,
}: {
  label?: string;
  items: ActionMenuItem[];
  align?: "left" | "right";
  placement?: "bottom" | "top";
  triggerClassName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div
      ref={rootRef}
      className="relative inline-flex"
      onClick={(event) => event.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "inline-flex h-8 w-8 items-center justify-center rounded-md border border-border-subtle bg-white text-ink-600 hover:border-border-strong hover:bg-slate-50 hover:text-ink-900 transition-colors cursor-pointer",
          triggerClassName
        )}
      >
        <span aria-hidden="true" className="text-base leading-none font-bold tracking-tight">⋯</span>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className={cn(
            "absolute min-w-[200px] rounded-lg border border-border-subtle bg-white p-1 shadow-dialog z-40 space-y-0.5",
            placement === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
            align === "left" ? "left-0" : "right-0"
          )}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              className={cn(
                "flex w-full items-center rounded-md px-3 py-2 text-left text-xs font-medium transition-colors bg-transparent border-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
                item.danger
                  ? "text-rose-700 hover:bg-rose-50"
                  : "text-ink-800 hover:bg-slate-100 hover:text-ink-900"
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
