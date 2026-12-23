import { useState } from "react";
import { DownloadIcon, EyeIcon, PencilIcon } from "../../shared/components/Icon";
import { ActionMenu, type ActionMenuItem, Badge, Button } from "../../shared/ui";
import type { CandidateCvRecord } from "./CandidateCvPanel";
import type { CvDraftRecord } from "./cv-builder/cvDocument";
import { CvDraftThumbnail } from "./CvDraftThumbnail";
import { CvPdfThumbnail } from "./CvPdfThumbnail";
import {
  canRetryCv,
  cvFailureInstruction,
  cvStatusLabels,
  formatCvFileSize,
  pendingCvStatuses,
  reviewCvStatuses,
} from "./cvStatus";

export type CvLibraryViewMode = "grid" | "list";

const templateLabels: Record<string, string> = {
  classic: "Classic",
  modern: "Modern",
  minimal: "Minimal",
  executive: "Executive",
};

export function formatShortDate(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const date = new Date(ms);
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function statusBadgeTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (status === "CONFIRMED") return "success";
  if (reviewCvStatuses.includes(status)) return "warning";
  if (pendingCvStatuses.includes(status)) return "info";
  if (status === "FAILED" || status === "REJECTED") return "danger";
  return "neutral";
}

type UploadedCardProps = {
  cv: CandidateCvRecord;
  accessToken: string;
  userId?: string;
  viewMode: CvLibraryViewMode;
  dirty: boolean;
  openingActionKey: string | null;
  loadingReview: boolean;
  retrying: boolean;
  downloading: boolean;
  onPreviewPdf: () => void;
  onDownload: () => void;
  onOpenReview: () => void;
  onRetry: () => void;
  onRecommendJobs?: () => void;
  onOpenBuilder: () => void;
  onOpenOverlayEditor: () => void;
  onDelete: () => void;
};

/** Visual A4 preview card (or compact list row) for an uploaded CV PDF. */
export function CvUploadedCard({
  cv,
  accessToken,
  userId,
  viewMode,
  dirty,
  openingActionKey,
  loadingReview,
  retrying,
  downloading,
  onPreviewPdf,
  onDownload,
  onOpenReview,
  onRetry,
  onRecommendJobs,
  onOpenBuilder,
  onOpenOverlayEditor,
  onDelete,
}: UploadedCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const st = cv.activeVersion.processingStatus;
  const retryable = canRetryCv(st, cv.activeVersion.failureCode);
  const reviewable = st === "CONFIRMED" || reviewCvStatuses.includes(st);
  const isFailed = st === "FAILED" || st === "REJECTED";
  const isPending = pendingCvStatuses.includes(st);
  const createdShort = formatShortDate(cv.createdAt);

  const overflowItems: ActionMenuItem[] = [
    ...(reviewable
      ? [
          {
            label: openingActionKey === `builder:${cv.cvId}` ? "Đang mở…" : "Tinh chỉnh bằng CV Builder",
            disabled: dirty || openingActionKey !== null,
            onClick: onOpenBuilder,
          },
        ]
      : []),
    ...(!isFailed
      ? [
          {
            label: openingActionKey === `overlay:${cv.cvId}` ? "Đang tải PDF…" : "Sửa trực tiếp trên PDF",
            disabled: dirty || openingActionKey !== null,
            onClick: onOpenOverlayEditor,
          },
        ]
      : []),
    {
      label: "Xóa CV",
      danger: true,
      onClick: onDelete,
    },
  ];

  const primaryActions = (
    <>
      {st === "CONFIRMED" && onRecommendJobs ? (
        <>
          <Button type="button" size="sm" onClick={onRecommendJobs}>
            Gợi ý việc làm
          </Button>
          {reviewable && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loadingReview}
              onClick={onOpenReview}
            >
              {loadingReview ? "Đang tải bản phân tích…" : "Xem bản phân tích"}
            </Button>
          )}
        </>
      ) : reviewable ? (
        <Button type="button" size="sm" disabled={loadingReview} onClick={onOpenReview}>
          {loadingReview ? "Đang tải bản phân tích…" : "Xem bản phân tích"}
        </Button>
      ) : retryable ? (
        <Button type="button" size="sm" disabled={retrying} onClick={onRetry}>
          {retrying ? "Đang gửi yêu cầu…" : "Thử lại"}
        </Button>
      ) : isPending ? (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" aria-hidden="true" />
          Đang xử lý tự động…
        </span>
      ) : null}
    </>
  );

  if (viewMode === "list") {
    return (
      <article className="cv-item flex flex-col gap-3 rounded-lg border border-border-subtle bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4 shadow-xs transition-all hover:border-brand-300 hover:shadow-card-hover">
        <div className="flex min-w-0 items-start gap-3.5">
          <button
            type="button"
            onClick={onPreviewPdf}
            aria-label={`Xem nhanh PDF ${cv.title}`}
            className="relative aspect-[210/285] w-14 sm:w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-0 shadow-2xs transition hover:border-brand-400 cursor-pointer"
          >
            <CvPdfThumbnail
              cvId={cv.cvId}
              cvVersionId={cv.activeVersion.cvVersionId}
              accessToken={accessToken}
              userId={userId}
              title={cv.title}
              originalFilename={cv.activeVersion.originalFilename}
              processingStatus={st}
              size="compact"
            />
          </button>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="m-0 truncate text-base font-bold text-ink-900">{cv.title}</h3>
              <Badge tone={statusBadgeTone(st)}>{cvStatusLabels[st] ?? st}</Badge>
            </div>
            <p className="m-0 truncate text-xs text-ink-500">
              {cv.activeVersion.originalFilename} · {formatCvFileSize(cv.activeVersion.sizeBytes)}
              {createdShort ? ` · Tải lên ${createdShort}` : ""}
            </p>
            {isFailed && (
              <p className="m-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                {cvFailureInstruction(cv.activeVersion.failureCode)}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5 sm:shrink-0 sm:justify-end sm:border-t-0 sm:pt-0">
          <div className="flex flex-wrap items-center gap-2">
            {primaryActions}
            {!isFailed && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={downloading}
                onClick={onDownload}
              >
                <DownloadIcon size={14} aria-hidden="true" />
                <span>{downloading ? "Đang tải…" : "Tải về"}</span>
              </Button>
            )}
            <Button type="button" size="sm" variant="secondary" onClick={onPreviewPdf}>
              <EyeIcon size={14} aria-hidden="true" />
              <span>Xem PDF</span>
            </Button>
          </div>
          <ActionMenu label={`Thao tác khác cho ${cv.title}`} items={overflowItems} placement="bottom" />
        </div>
      </article>
    );
  }

  return (
    <article className="cv-item group relative flex flex-col gap-3">
      <div className="relative">
        <div className="relative aspect-[210/285] w-full overflow-hidden rounded-lg border border-border-strong bg-surface transition-colors group-hover:border-brand-400">
          <button
            type="button"
            onClick={onPreviewPdf}
            aria-label={`Xem nhanh PDF ${cv.title}`}
            className="block h-full w-full cursor-pointer border-0 bg-transparent p-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
          >
            <CvPdfThumbnail
              cvId={cv.cvId}
              cvVersionId={cv.activeVersion.cvVersionId}
              accessToken={accessToken}
              userId={userId}
              title={cv.title}
              originalFilename={cv.activeVersion.originalFilename}
              processingStatus={st}
              size="card"
            />
          </button>

          <div className="pointer-events-none absolute top-3 right-3 z-10">
            <Badge tone={statusBadgeTone(st)} className="shadow-xs backdrop-blur-xs">
              {cvStatusLabels[st] ?? st}
            </Badge>
          </div>

          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-gradient-to-t from-slate-900/65 via-slate-900/20 to-transparent transition-opacity duration-150 ${
              menuOpen
                ? "opacity-100"
                : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
            }`}
          />
        </div>

        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-center justify-center px-3 pb-3 transition-all duration-150 ${
            menuOpen
              ? "opacity-100 translate-y-0"
              : "opacity-100 sm:opacity-0 sm:translate-y-1 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0"
          }`}
        >
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5">
            {!isFailed && (
              <button
                type="button"
                disabled={downloading}
                onClick={onDownload}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/80 bg-white/95 px-3 text-xs font-semibold text-ink-900 shadow-sm backdrop-blur-xs transition hover:bg-white cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <DownloadIcon size={13} aria-hidden="true" />
                <span>{downloading ? "Đang tải…" : "Tải về"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onPreviewPdf}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/80 bg-white/95 px-3 text-xs font-semibold text-ink-900 shadow-sm backdrop-blur-xs transition hover:bg-white cursor-pointer"
            >
              <EyeIcon size={13} aria-hidden="true" />
              <span>Xem PDF</span>
            </button>

            <ActionMenu
              label={`Thao tác khác cho ${cv.title}`}
              items={overflowItems}
              placement="top"
              onOpenChange={setMenuOpen}
              triggerClassName="h-8 w-8 rounded-md border border-white/80 bg-white/95 text-ink-800 shadow-sm backdrop-blur-xs hover:bg-white"
            />
          </div>
        </div>
      </div>

      <div className="space-y-2 px-0.5">
        <div>
          <h3 className="m-0 truncate text-base font-bold text-ink-900">{cv.title}</h3>
          <p className="m-0 mt-0.5 break-words text-xs text-ink-500">
            {cv.activeVersion.originalFilename} · {formatCvFileSize(cv.activeVersion.sizeBytes)}
            {createdShort ? ` · ${createdShort}` : ""}
          </p>
        </div>

        {isFailed && (
          <p className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {cvFailureInstruction(cv.activeVersion.failureCode)}
          </p>
        )}

        {(st === "CONFIRMED" && onRecommendJobs) || reviewable || retryable || isPending ? (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">{primaryActions}</div>
        ) : null}
      </div>
    </article>
  );
}

type DraftCardProps = {
  draft: CvDraftRecord;
  viewMode: CvLibraryViewMode;
  dirty: boolean;
  duplicating: boolean;
  disableDuplicate: boolean;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
};

/** Visual A4 preview card (or compact list row) for a saved CV Builder draft. */
export function CvDraftCard({
  draft,
  viewMode,
  dirty,
  duplicating,
  disableDuplicate,
  onEdit,
  onDuplicate,
  onDelete,
}: DraftCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const templateLabel = templateLabels[draft.templateId] ?? draft.templateId;
  const updatedShort = formatShortDate(draft.updatedAt);

  const overflowItems: ActionMenuItem[] = [
    {
      label: duplicating ? "Đang nhân bản…" : "Nhân bản",
      disabled: dirty || disableDuplicate,
      onClick: onDuplicate,
    },
    {
      label: "Xóa bản nháp",
      danger: true,
      onClick: onDelete,
    },
  ];

  if (viewMode === "list") {
    return (
      <article className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4 shadow-xs transition-all hover:border-brand-300 hover:shadow-card-hover">
        <div className="flex min-w-0 items-start gap-3.5">
          <button
            type="button"
            disabled={dirty}
            onClick={onEdit}
            aria-label={`Mở bản nháp ${draft.title}`}
            className="relative aspect-[210/285] w-14 sm:w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-0 shadow-2xs transition hover:border-brand-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CvDraftThumbnail draft={draft} size="compact" />
          </button>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="m-0 truncate text-sm font-bold text-ink-900">{draft.title}</h4>
              <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-ink-700">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: draft.accentColor || "#00b14f" }}
                  aria-hidden="true"
                />
                Bản nháp
              </span>
            </div>
            <p className="m-0 truncate text-xs text-ink-500">
              Mẫu {templateLabel} · Phiên bản {draft.version + 1}
              {updatedShort ? ` · Cập nhật ${updatedShort}` : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5 sm:shrink-0 sm:justify-end sm:border-t-0 sm:pt-0">
          <Button type="button" size="sm" variant="secondary" disabled={dirty} onClick={onEdit}>
            <PencilIcon size={13} aria-hidden="true" />
            <span>Chỉnh sửa tiếp</span>
          </Button>
          <ActionMenu label={`Thao tác khác cho ${draft.title}`} items={overflowItems} placement="bottom" />
        </div>
      </article>
    );
  }

  return (
    <article className="group relative flex flex-col gap-3">
      <div className="relative">
        <div className="relative aspect-[210/285] w-full overflow-hidden rounded-lg border border-border-strong bg-surface transition-colors group-hover:border-brand-400">
          <button
            type="button"
            disabled={dirty}
            onClick={onEdit}
            aria-label={`Mở bản nháp ${draft.title}`}
            className="block h-full w-full cursor-pointer border-0 bg-transparent p-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CvDraftThumbnail draft={draft} size="card" />
          </button>

          <div className="pointer-events-none absolute top-3 right-3 z-10">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200/90 bg-white/95 px-2.5 py-0.5 text-[11px] font-semibold text-ink-700 shadow-xs backdrop-blur-xs">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: draft.accentColor || "#00b14f" }}
                aria-hidden="true"
              />
              Bản nháp
            </span>
          </div>

          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-gradient-to-t from-slate-900/65 via-slate-900/20 to-transparent transition-opacity duration-150 ${
              menuOpen
                ? "opacity-100"
                : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
            }`}
          />
        </div>

        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-center justify-center px-3 pb-3 transition-all duration-150 ${
            menuOpen
              ? "opacity-100 translate-y-0"
              : "opacity-100 sm:opacity-0 sm:translate-y-1 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0"
          }`}
        >
          <div className="pointer-events-auto flex items-center justify-center gap-1.5">
            <button
              type="button"
              disabled={dirty}
              onClick={onEdit}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/80 bg-white/95 px-3.5 text-xs font-semibold text-ink-900 shadow-sm backdrop-blur-xs transition hover:bg-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <PencilIcon size={13} aria-hidden="true" />
              <span>Chỉnh sửa tiếp</span>
            </button>

            <ActionMenu
              label={`Thao tác khác cho ${draft.title}`}
              items={overflowItems}
              placement="top"
              onOpenChange={setMenuOpen}
              triggerClassName="h-8 w-8 rounded-md border border-white/80 bg-white/95 text-ink-800 shadow-sm backdrop-blur-xs hover:bg-white"
            />
          </div>
        </div>
      </div>

      <div className="px-0.5">
        <h4 className="m-0 truncate text-sm font-bold text-ink-900">{draft.title}</h4>
        <p className="m-0 mt-0.5 break-words text-xs text-ink-500">
          Mẫu {templateLabel} · Phiên bản {draft.version + 1}
          {updatedShort ? ` · Cập nhật ${updatedShort}` : ""}
        </p>
      </div>
    </article>
  );
}
