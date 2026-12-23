import { FormEvent, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, apiDownload, apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";
import { ConfirmDialog } from "../../shared/components/ConfirmDialog";
import { CvPreviewModal } from "../../shared/components/CvPreviewModal";
import {
  externalAiPolicyVersion,
  ExternalAiConsent
} from "../../shared/components/ExternalAiConsent";
import { GridIcon, ListIcon, PlusIcon, UploadIcon } from "../../shared/components/Icon";
import { Button, Card, ErrorBanner } from "../../shared/ui";
import { useUnsavedChanges } from "../../shared/useUnsavedChanges";
import {
  createCvDocument,
  fromServerDraft,
  toServerDraftRequest,
  type CvDocument,
  type CvDraftRecord,
  type TemplateId,
} from "./cv-builder/cvDocument";
import { importParsedCv } from "./cv-builder/cvImport";
import { CvTemplateGallery } from "./cv-builder/CvTemplateGallery";
import { CvTemplatePreviewModal } from "./cv-builder/CvTemplatePreviewModal";
import type { CvBuilderRouteState } from "./cv-builder/CvBuilderPage";
import type { CandidateProfile } from "./CandidateProfilePage";
import { CvDraftCard, CvUploadedCard, type CvLibraryViewMode } from "./CvLibraryCards";
import { evictCvThumbnail } from "./CvPdfThumbnail";
import {
  formatCvFileSize,
  pendingCvStatuses,
  reviewCvStatuses
} from "./cvStatus";
import { ParsedCvPayload, ParsedCvReview, ParsedCvReviewData } from "./ParsedCvReview";

export type CandidateCvRecord = {
  cvId: string;
  title: string;
  status: string;
  version: number;
  createdAt?: string;
  activeVersion: {
    cvVersionId: string;
    originalFilename: string;
    sizeBytes: number;
    processingStatus: string;
    version: number;
    failureCode: string | null;
  };
};

type Props = {
  session: AuthSession;
  profile?: CandidateProfile | null;
  onProfileUpdated?: (updated: CandidateProfile) => void;
  onOpenBuilder?: (launch: CvBuilderRouteState) => void;
  initialOverlayEditor?: { initialBytes: Uint8Array | null; initialTitle: string } | null;
  onLogout?: () => void;
  onRecommendJobs?: (cvId: string) => void;
};

const MAX_CV_BYTES = 10 * 1024 * 1024;
const CvBuilder = lazy(() => import("./cv-builder/CvBuilder"));
const PdfOverlayEditor = lazy(() =>
  import("./cv-builder/PdfOverlayEditor").then((module) => ({ default: module.PdfOverlayEditor }))
);

function getErrorMessage(error: unknown): string {
  return error instanceof ApiClientError
    ? error.error.message
    : "Không thể kết nối tới Gateway. Vui lòng thử lại.";
}

function isCvDraftRecord(value: unknown): value is CvDraftRecord {
  return Boolean(
    value &&
    typeof value === "object" &&
    "draftId" in value &&
    typeof (value as CvDraftRecord).draftId === "string" &&
    "templateId" in value &&
    "payload" in value
  );
}

export function CandidateCvPanel({
  session,
  profile,
  onProfileUpdated,
  onOpenBuilder,
  initialOverlayEditor = null,
  onLogout,
  onRecommendJobs,
}: Props) {
  const [workspaceTab, setWorkspaceTab] = useState<"library" | "templates">("library");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingDraft, setEditingDraft] = useState<CvDraftRecord | null>(null);
  const [initialBuilderDoc, setInitialBuilderDoc] = useState<CvDocument | null>(null);
  const [referencePdf, setReferencePdf] = useState<{ bytes: Uint8Array; title: string } | null>(null);
  const [overlayEditor, setOverlayEditor] = useState<{ initialBytes: Uint8Array | null; initialTitle: string } | null>(
    () => initialOverlayEditor,
  );

  useEffect(() => {
    if (initialOverlayEditor) {
      setOverlayEditor(initialOverlayEditor);
    }
  }, [initialOverlayEditor]);

  function openBuilderStudio(launch: CvBuilderRouteState) {
    if (onOpenBuilder) {
      onOpenBuilder({ ...launch, cvs });
      return;
    }
    setEditingDraft(launch.draft ?? null);
    setInitialBuilderDoc(launch.doc ?? null);
    setReferencePdf(
      launch.referencePdfBytes
        ? { bytes: launch.referencePdfBytes, title: launch.referencePdfTitle ?? "PDF gốc" }
        : null,
    );
    setBuilderOpen(true);
  }
  const [openingActionKey, setOpeningActionKey] = useState<string | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<{ templateId: TemplateId; accentColor: string } | null>(null);
  const [serverDrafts, setServerDrafts] = useState<CvDraftRecord[]>([]);
  const [deletingDraft, setDeletingDraft] = useState<CvDraftRecord | null>(null);
  const [deletingDraftBusy, setDeletingDraftBusy] = useState(false);
  const [cvs, setCvs] = useState<CandidateCvRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [externalAiConsent, setExternalAiConsent] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [retryingCvId, setRetryingCvId] = useState<string | null>(null);
  const [downloadingCvId, setDownloadingCvId] = useState<string | null>(null);
  const [deletingCv, setDeletingCv] = useState<CandidateCvRecord | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [previewingCv, setPreviewingCv] = useState<CandidateCvRecord | null>(null);
  const [viewMode, setViewMode] = useState<CvLibraryViewMode>("grid");
  const [draggingUpload, setDraggingUpload] = useState(false);

  const [activeCv, setActiveCv] = useState<CandidateCvRecord | null>(null);
  const [review, setReview] = useState<ParsedCvReviewData | null>(null);
  const [draft, setDraft] = useState<ParsedCvPayload | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [loadingReview, setLoadingReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const listGeneration = useRef(0);
  const mutationEpoch = useRef(0);
  const reviewRequestSeq = useRef(0);
  const uploadSectionRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const dirty = Boolean(draft && JSON.stringify(draft) !== savedSnapshot);
  useUnsavedChanges(dirty, () => {
    setError("Bạn có thay đổi chưa lưu. Vui lòng lưu hoặc hủy trước khi rời trang.");
  });

  const loadCvs = useCallback(async () => {
    const seq = ++listGeneration.current;
    const epochAtStart = mutationEpoch.current;
    setLoading(true);
    try {
      const items = await apiRequest<CandidateCvRecord[]>("/api/v2/cvs", {
        accessToken: session.accessToken
      });
      if (seq !== listGeneration.current || epochAtStart !== mutationEpoch.current) return;
      const activeItems = items.filter((cv) => cv.status === "ACTIVE");
      setCvs((current) =>
        activeItems.map((incoming) => {
          const existing = current.find((item) => item.cvId === incoming.cvId);
          if (
            existing &&
            existing.activeVersion.cvVersionId === incoming.activeVersion.cvVersionId &&
            existing.activeVersion.version > incoming.activeVersion.version
          ) {
            return existing;
          }
          return incoming;
        })
      );
      setError(null);
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) {
        onLogout?.();
      } else {
        setError(getErrorMessage(requestError));
      }
    } finally {
      if (seq === listGeneration.current) setLoading(false);
    }
  }, [onLogout, session.accessToken]);

  const loadDrafts = useCallback(async () => {
    try {
      const items = await apiRequest<unknown>("/api/v2/cvs/drafts", {
        accessToken: session.accessToken
      });
      if (Array.isArray(items)) {
        setServerDrafts(items.filter(isCvDraftRecord));
      }
    } catch {
      // Keep CV library functional even if draft listing is unavailable.
    }
  }, [session.accessToken]);

  useEffect(() => {
    void loadCvs();
    void loadDrafts();
  }, [loadCvs, loadDrafts]);

  useEffect(() => {
    if (!cvs.some((cv) => pendingCvStatuses.includes(cv.activeVersion.processingStatus))) return;
    const timer = window.setInterval(() => {
      void loadCvs();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [cvs, loadCvs]);

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploading) return;
    setError(null);
    setUploadMessage(null);

    if (!selectedFile) {
      setError("Vui lòng chọn một tệp PDF.");
      return;
    }
    if (selectedFile.size === 0) {
      setError("File PDF phải có nội dung.");
      return;
    }
    if (selectedFile.size > MAX_CV_BYTES) {
      setError("Kích thước tệp vượt quá giới hạn 10 MiB.");
      return;
    }

    const formData = new FormData();
    formData.append("file", selectedFile);
    if (title.trim()) formData.append("title", title.trim());
    formData.append("externalAiConsent", String(externalAiConsent));
    if (externalAiConsent) {
      formData.append("externalAiPolicyVersion", externalAiPolicyVersion);
    }

    setUploading(true);
    try {
      mutationEpoch.current += 1;
      await apiRequest<CandidateCvRecord>("/api/v2/cvs", {
        method: "POST",
        accessToken: session.accessToken,
        body: formData
      });
      setTitle("");
      setSelectedFile(null);
      setFileInputKey((k) => k + 1);
      setExternalAiConsent(false);
      setUploadMessage("CV đã được lưu an toàn. Kết quả phân tích sẽ hiển thị trong danh sách bên dưới.");
      await loadCvs();
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setUploading(false);
    }
  }

  async function handleRetry(cv: CandidateCvRecord) {
    if (retryingCvId) return;
    setRetryingCvId(cv.cvId);
    setError(null);
    try {
      const updated = await apiRequest<CandidateCvRecord>(`/api/v2/cvs/${cv.cvId}/retry`, {
        method: "POST",
        accessToken: session.accessToken,
        body: JSON.stringify({
          cvVersionId: cv.activeVersion.cvVersionId,
          expectedVersion: cv.activeVersion.version
        })
      });
      mutationEpoch.current += 1;
      setCvs((current) => current.map((item) => (item.cvId === cv.cvId ? updated : item)));
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setRetryingCvId(null);
    }
  }

  async function openReview(cv: CandidateCvRecord) {
    if (dirty) {
      setError("Bạn có thay đổi chưa lưu. Vui lòng lưu hoặc hủy trước khi chuyển sang CV khác.");
      return;
    }
    const seq = ++reviewRequestSeq.current;
    setActiveCv(cv);
    setReview(null);
    setDraft(null);
    setSavedSnapshot("");
    setLoadingReview(true);
    setError(null);
    try {
      const result = await apiRequest<ParsedCvReviewData>(
        `/api/v2/parsed-cvs/${cv.activeVersion.cvVersionId}`,
        { accessToken: session.accessToken }
      );
      if (seq !== reviewRequestSeq.current) return;
      setReview(result);
      setDraft(result.payload);
      setSavedSnapshot(JSON.stringify(result.payload));
    } catch (requestError) {
      if (seq !== reviewRequestSeq.current) return;
      setActiveCv(null);
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      if (seq === reviewRequestSeq.current) setLoadingReview(false);
    }
  }

  function closeReview() {
    if (dirty) {
      setError("Bạn có thay đổi chưa lưu. Vui lòng lưu thay đổi trước khi đóng.");
      return;
    }
    reviewRequestSeq.current += 1;
    setActiveCv(null);
    setReview(null);
    setDraft(null);
    setSavedSnapshot("");
  }

  async function saveDraft() {
    if (!review || !draft || !activeCv || saving) return;
    setSaving(true);
    setError(null);
    const sanitizedPayload: ParsedCvPayload = {
      ...draft,
      experiences: draft.experiences.map((exp) => ({
        ...exp,
        responsibilities: exp.responsibilities.map((line) => line.trim()).filter(Boolean)
      }))
    };
    try {
      const updated = await apiRequest<ParsedCvReviewData>(
        `/api/v2/parsed-cvs/${review.cvVersionId}`,
        {
          method: "PUT",
          accessToken: session.accessToken,
          body: JSON.stringify({ cvId: activeCv.cvId, expectedRevisionId: review.revisionId, payload: sanitizedPayload })
        }
      );
      setReview(updated);
      setDraft(updated.payload);
      setSavedSnapshot(JSON.stringify(updated.payload));
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function confirmReview() {
    if (!review || dirty || confirming) return;
    setConfirming(true);
    setError(null);
    try {
      const confirmed = await apiRequest<ParsedCvReviewData>(
        `/api/v2/parsed-cvs/${review.cvVersionId}/confirm`,
        {
          method: "POST",
          accessToken: session.accessToken,
          body: JSON.stringify({ expectedRevisionId: review.revisionId })
        }
      );
      setReview(confirmed);
      setDraft(confirmed.payload);
      setSavedSnapshot(JSON.stringify(confirmed.payload));
      await loadCvs();
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setConfirming(false);
    }
  }

  async function confirmDeleteCv() {
    if (!deletingCv || deletingBusy) return;
    setDeletingBusy(true);
    setError(null);
    try {
      await apiRequest<void>(`/api/v2/cvs/${deletingCv.cvId}?version=${deletingCv.version}`, {
        method: "DELETE",
        accessToken: session.accessToken
      });
      mutationEpoch.current += 1;
      evictCvThumbnail(deletingCv.cvId);
      if (activeCv?.cvId === deletingCv.cvId) {
        reviewRequestSeq.current += 1;
        setActiveCv(null);
        setReview(null);
        setDraft(null);
        setSavedSnapshot("");
      }
      setCvs((current) => current.filter((item) => item.cvId !== deletingCv.cvId));
      setDeletingCv(null);
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setDeletingBusy(false);
    }
  }

  async function confirmDeleteDraft() {
    if (!deletingDraft || deletingDraftBusy) return;
    setDeletingDraftBusy(true);
    setError(null);
    try {
      await apiRequest<void>(
        `/api/v2/cvs/drafts/${deletingDraft.draftId}?version=${deletingDraft.version}`,
        { method: "DELETE", accessToken: session.accessToken }
      );
      setServerDrafts((current) => current.filter((item) => item.draftId !== deletingDraft.draftId));
      setDeletingDraft(null);
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setDeletingDraftBusy(false);
    }
  }

  async function fetchCvPdfBytes(cv: CandidateCvRecord): Promise<Uint8Array> {
    const { blob } = await apiDownload(
      `/api/v2/cvs/${cv.cvId}/file?cvVersionId=${cv.activeVersion.cvVersionId}`,
      { accessToken: session.accessToken }
    );
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function handleDownloadCv(cv: CandidateCvRecord) {
    if (downloadingCvId) return;
    setDownloadingCvId(cv.cvId);
    setError(null);
    try {
      const { blob, filename } = await apiDownload(
        `/api/v2/cvs/${encodeURIComponent(cv.cvId)}/file?cvVersionId=${encodeURIComponent(cv.activeVersion.cvVersionId)}`,
        { accessToken: session.accessToken }
      );
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = cv.activeVersion.originalFilename || filename || "candidate-cv.pdf";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setDownloadingCvId(null);
    }
  }

  function scrollToUpload() {
    uploadSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    fileInputRef.current?.focus();
  }

  async function openCvInBuilder(cv: CandidateCvRecord) {
    if (openingActionKey) return;
    const cvVersionId = cv.activeVersion?.cvVersionId;
    if (!cvVersionId) return;
    setOpeningActionKey(`builder:${cv.cvId}`);
    setError(null);
    try {
      const reviewData = await apiRequest<ParsedCvReviewData>(
        `/api/v2/parsed-cvs/${encodeURIComponent(cvVersionId)}`,
        { accessToken: session.accessToken }
      );
      const base = createCvDocument();
      base.title = (cv.title || cv.activeVersion.originalFilename.replace(/\.pdf$/i, "") || "CV của tôi").slice(0, 120);
      const imported = importParsedCv(base, reviewData.payload);
      let pdfRef: { bytes: Uint8Array; title: string } | null = null;
      try {
        const bytes = await fetchCvPdfBytes(cv);
        pdfRef = { bytes, title: cv.title || cv.activeVersion.originalFilename };
      } catch {
        // Still allow structured editing if binary download is temporarily unavailable.
      }
      openBuilderStudio({
        draft: null,
        doc: imported,
        referencePdfBytes: pdfRef?.bytes ?? null,
        referencePdfTitle: pdfRef?.title,
      });
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setOpeningActionKey(null);
    }
  }

  async function openCvInOverlayEditor(cv: CandidateCvRecord) {
    if (openingActionKey) return;
    setOpeningActionKey(`overlay:${cv.cvId}`);
    setError(null);
    try {
      const bytes = await fetchCvPdfBytes(cv);
      setOverlayEditor({
        initialBytes: bytes,
        initialTitle: cv.title || cv.activeVersion.originalFilename.replace(/\.pdf$/i, "") || "CV chỉnh sửa trực tiếp",
      });
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setOpeningActionKey(null);
    }
  }

  async function duplicateServerDraft(item: CvDraftRecord) {
    if (openingActionKey) return;
    setOpeningActionKey(`dup:${item.draftId}`);
    setError(null);
    try {
      const sourceDoc = fromServerDraft(item);
      sourceDoc.title = `${item.title} (Bản sao)`.slice(0, 120);
      const saved = await apiRequest<CvDraftRecord>("/api/v2/cvs/drafts", {
        method: "POST",
        accessToken: session.accessToken,
        body: JSON.stringify(toServerDraftRequest(sourceDoc, 0)),
      });
      setServerDrafts((current) => [saved, ...current]);
    } catch (requestError) {
      if (requestError instanceof ApiClientError && requestError.status === 401) onLogout?.();
      else setError(getErrorMessage(requestError));
    } finally {
      setOpeningActionKey(null);
    }
  }

  const reviewOpen = Boolean(activeCv && !loadingReview && review && draft);

  const pairedPreviews = viewMode === "grid" && cvs.length === 1 && serverDrafts.length === 1;
  const libraryLayout = viewMode === "list"
    ? "space-y-3"
    : pairedPreviews
      ? "grid grid-cols-1"
      : "grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

  const uploadCard = (
    <div
      ref={uploadSectionRef}
      onDragOver={(event) => {
        event.preventDefault();
        setDraggingUpload(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDraggingUpload(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDraggingUpload(false);
        const dropped = event.dataTransfer.files?.[0] ?? null;
        if (dropped) setSelectedFile(dropped);
      }}
      className={`@container rounded-lg border p-4 sm:p-5 space-y-4 transition-colors ${
        draggingUpload ? "border-brand-500 bg-brand-50/30" : "border-border-subtle bg-surface"
      }`}
    >
      <div>
        <h3 className="m-0 text-base font-semibold text-ink-900">Tải CV mới</h3>
        <p className="m-0 mt-1 text-sm text-ink-600">Bạn có thể kiểm tra và xác nhận thông tin sau khi tải lên.</p>
      </div>

      <form aria-label="Tải CV mới" onSubmit={handleUpload} className="space-y-4">
        <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-4">
          <label className="block text-sm font-medium text-ink-800">
            Tên CV (tuỳ chọn)
            <input
              type="text"
              maxLength={180}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Ví dụ: Backend Java CV 2026"
              className="mt-1.5 h-10 w-full rounded-md border border-border-strong bg-white px-3.5 text-sm text-ink-900 focus:border-brand-600 focus:outline-none"
            />
          </label>

          <div className="block text-sm font-medium text-ink-800">
            <label htmlFor="candidate-cv-file-input" className="block cursor-pointer">
              File PDF (tối đa 10 MiB)
            </label>
            <input
              id="candidate-cv-file-input"
              ref={fileInputRef}
              key={fileInputKey}
              type="file"
              accept=".pdf,application/pdf"
              onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}
              className="peer sr-only"
            />
            <label
              htmlFor="candidate-cv-file-input"
              className={`mt-1.5 flex h-10 items-center justify-between gap-2 rounded-md border border-dashed px-3 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 text-xs transition-colors cursor-pointer ${
                selectedFile
                  ? "border-brand-400 bg-brand-50/40 text-ink-900"
                  : "border-border-strong bg-slate-50/80 text-ink-600 hover:border-brand-400 hover:bg-brand-50/20"
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <UploadIcon size={16} className="shrink-0" aria-hidden="true" />
                <span className="truncate font-medium">
                  {selectedFile
                    ? `${selectedFile.name} (${formatCvFileSize(selectedFile.size)})`
                    : "Kéo thả PDF vào đây"}
                </span>
              </span>
              <span className="shrink-0 font-semibold text-brand-700">
                {selectedFile ? "Đổi file" : "Chọn file"}
              </span>
            </label>
          </div>
        </div>

        <ExternalAiConsent checked={externalAiConsent} onChange={setExternalAiConsent} />

        <div className="flex justify-end">
          <Button type="submit" disabled={uploading}>
            {uploading ? "Đang tải lên…" : "Tải CV lên"}
          </Button>
        </div>
      </form>
    </div>
  );

  const draftsSection = serverDrafts.length > 0 && (
    <section
      aria-label="Bản nháp CV đã lưu"
      className="min-w-0 space-y-3"
    >
      <div className="flex min-h-8 items-center gap-2">
        <h3 className="m-0 text-base font-semibold text-ink-900">Bản nháp CV tự tạo</h3>
        <span className="rounded-sm bg-slate-100 px-2 text-xs font-semibold text-ink-700">
          {serverDrafts.length}
        </span>
      </div>

      <div className={libraryLayout}>
        {serverDrafts.map((item) => (
          <CvDraftCard
            key={item.draftId}
            draft={item}
            viewMode={viewMode}
            dirty={dirty}
            duplicating={openingActionKey === `dup:${item.draftId}`}
            disableDuplicate={openingActionKey !== null}
            onEdit={() => openBuilderStudio({ draft: item, doc: null })}
            onDuplicate={() => void duplicateServerDraft(item)}
            onDelete={() => setDeletingDraft(item)}
          />
        ))}
      </div>
    </section>
  );

  return (
    <div className="space-y-6">
      {reviewOpen && activeCv && review && draft ? (
        <section aria-label="Kiểm tra bản phân tích CV" className="mx-auto max-w-4xl space-y-4">
          {error && <ErrorBanner tone="error" message={error} />}
          <ParsedCvReview
            review={review}
            draft={draft}
            dirty={dirty}
            saving={saving}
            confirming={confirming}
            onDraftChange={setDraft}
            onSave={() => void saveDraft()}
            onDiscard={() => {
              if (!review) return;
              setDraft(structuredClone(review.payload));
              setError(null);
            }}
            onConfirm={() => void confirmReview()}
            onClose={closeReview}
            onPreviewPdf={() => setPreviewingCv(activeCv)}
            onRecommendJobs={
              onRecommendJobs ? () => onRecommendJobs(activeCv.cvId) : undefined
            }
          />
        </section>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_auto] items-center gap-3 sm:grid-cols-[1fr_auto_auto]">
            <h2 className="m-0 text-xl font-bold text-ink-900">CV của tôi</h2>
            <div className="col-span-2 row-start-2 flex flex-wrap gap-2 sm:col-span-1 sm:row-auto">
              <Button
                type="button"
                size="sm"
                disabled={dirty}
                onClick={() => openBuilderStudio({ draft: null, doc: null })}
              >
                <PlusIcon size={15} aria-hidden="true" />
                <span>Tạo CV theo mẫu</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={dirty}
                onClick={() => {
                  setOverlayEditor({ initialBytes: null, initialTitle: "CV chỉnh sửa PDF trực tiếp" });
                }}
              >
                Sửa file PDF trực tiếp
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                void loadCvs();
                void loadDrafts();
              }}
              disabled={loading}
            >
              Làm mới
            </Button>
          </div>

          {error && <ErrorBanner tone="error" message={error} />}
          {uploadMessage && (
            <p
              className="success-message rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 m-0"
              role="status"
            >
              {uploadMessage}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle">
            <div className="flex flex-wrap gap-5" role="tablist" aria-label="Phân khu quản lý CV">
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === "library"}
                onClick={() => setWorkspaceTab("library")}
                className={`cursor-pointer border-b-2 py-3 text-sm font-semibold transition-colors ${
                  workspaceTab === "library"
                    ? "border-brand-600 text-brand-700"
                    : "border-transparent text-ink-600 hover:text-ink-900"
                }`}
              >
                CV và bản nháp ({cvs.length + serverDrafts.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === "templates"}
                onClick={() => setWorkspaceTab("templates")}
                className={`cursor-pointer border-b-2 py-3 text-sm font-semibold transition-colors ${
                  workspaceTab === "templates"
                    ? "border-brand-600 text-brand-700"
                    : "border-transparent text-ink-600 hover:text-ink-900"
                }`}
              >
                Kho mẫu CV
              </button>
            </div>

            {workspaceTab === "library" && (cvs.length > 0 || serverDrafts.length > 0) && (
              <div
                role="group"
                aria-label="Chế độ hiển thị danh sách CV"
                className="inline-flex items-center rounded-lg border border-border-subtle bg-slate-100/80 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "grid"}
                  onClick={() => setViewMode("grid")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                    viewMode === "grid"
                      ? "bg-white text-ink-900 shadow-2xs"
                      : "text-ink-600 hover:text-ink-900"
                  }`}
                >
                  <GridIcon size={14} aria-hidden="true" />
                  <span className="max-sm:sr-only">Lưới</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                    viewMode === "list"
                      ? "bg-white text-ink-900 shadow-2xs"
                      : "text-ink-600 hover:text-ink-900"
                  }`}
                >
                  <ListIcon size={14} aria-hidden="true" />
                  <span className="max-sm:sr-only">Danh sách</span>
                </button>
              </div>
            )}
          </div>

          {workspaceTab === "templates" ? (
            <Card padding="lg">
              <CvTemplateGallery
                onSelectTemplate={(templateId, accentColor) => setPreviewTemplate({ templateId, accentColor })}
              />
            </Card>
          ) : cvs.length > 0 ? (
            <div className={pairedPreviews
              ? "grid items-start gap-6 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1.25fr] sm:max-xl:[&>*:last-child]:col-span-2"
              : "space-y-6"
            }>
              <section
                aria-label="CV PDF trong thư viện"
                className="min-w-0 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-h-8 items-center gap-2">
                    <h3 className="m-0 text-base font-semibold text-ink-900">CV PDF trong thư viện</h3>
                    <span className="rounded-sm bg-slate-100 px-2 text-xs font-semibold text-ink-700">
                      {cvs.length}
                    </span>
                  </div>
                  <Button type="button" size="sm" variant="secondary" className={pairedPreviews ? "xl:hidden" : undefined} onClick={scrollToUpload}>
                    <UploadIcon size={14} aria-hidden="true" />
                    <span>Tải lên PDF</span>
                  </Button>
                </div>

                <div className={libraryLayout}>
                  {cvs.map((cv) => (
                    <CvUploadedCard
                      key={cv.cvId}
                      cv={cv}
                      accessToken={session.accessToken}
                      userId={session.userId}
                      viewMode={viewMode}
                      dirty={dirty}
                      openingActionKey={openingActionKey}
                      loadingReview={loadingReview && activeCv?.cvId === cv.cvId}
                      retrying={retryingCvId === cv.cvId}
                      downloading={downloadingCvId === cv.cvId}
                      onPreviewPdf={() => setPreviewingCv(cv)}
                      onDownload={() => void handleDownloadCv(cv)}
                      onOpenReview={() => void openReview(cv)}
                      onRetry={() => void handleRetry(cv)}
                      onRecommendJobs={onRecommendJobs ? () => onRecommendJobs(cv.cvId) : undefined}
                      onOpenBuilder={() => void openCvInBuilder(cv)}
                      onOpenOverlayEditor={() => void openCvInOverlayEditor(cv)}
                      onDelete={() => setDeletingCv(cv)}
                    />
                  ))}
                </div>
              </section>

              {draftsSection}
              {uploadCard}
            </div>
          ) : (
            <div className="space-y-6">
              {draftsSection}
              {uploadCard}
              {loading ? (
                <Card padding="lg" role="status">
                  <p className="text-sm text-ink-500 text-center m-0">Đang tải danh sách CV…</p>
                </Card>
              ) : null}
            </div>
          )}
        </>
      )}

      {previewingCv && (
        <CvPreviewModal
          open={true}
          onClose={() => setPreviewingCv(null)}
          title={previewingCv.title}
          filename={previewingCv.activeVersion.originalFilename}
          downloadPath={`/api/v2/cvs/${previewingCv.cvId}/file?cvVersionId=${previewingCv.activeVersion.cvVersionId}`}
          accessToken={session.accessToken}
        />
      )}

      <ConfirmDialog
        open={Boolean(deletingCv)}
        title="Xóa CV"
        description={
          deletingCv
            ? `Bạn chắc chắn muốn xóa CV "${deletingCv.title}"? Dữ liệu tệp và phân tích liên quan sẽ bị thu hồi khỏi thư viện.`
            : ""
        }
        confirmLabel={deletingBusy ? "Đang xóa…" : "Xác nhận xóa CV"}
        busy={deletingBusy}
        onCancel={() => {
          if (!deletingBusy) setDeletingCv(null);
        }}
        onConfirm={() => void confirmDeleteCv()}
      />

      <ConfirmDialog
        open={Boolean(deletingDraft)}
        title="Xóa bản nháp CV"
        description={
          deletingDraft
            ? `Bạn chắc chắn muốn xóa bản nháp "${deletingDraft.title}"? Thao tác này không ảnh hưởng các CV PDF đã tải lên thư viện.`
            : ""
        }
        confirmLabel={deletingDraftBusy ? "Đang xóa…" : "Xác nhận xóa bản nháp"}
        busy={deletingDraftBusy}
        onCancel={() => {
          if (!deletingDraftBusy) setDeletingDraft(null);
        }}
        onConfirm={() => void confirmDeleteDraft()}
      />

      <CvTemplatePreviewModal
        open={Boolean(previewTemplate)}
        templateId={previewTemplate?.templateId ?? null}
        initialAccentColor={previewTemplate?.accentColor ?? "#0f766e"}
        session={session}
        cvs={cvs}
        serverDrafts={serverDrafts}
        onClose={() => setPreviewTemplate(null)}
        onCreate={(doc) => {
          setPreviewTemplate(null);
          openBuilderStudio({ draft: null, doc });
        }}
        onLogout={onLogout}
      />

      {builderOpen && <Suspense fallback={<p role="status">Đang mở trình tạo CV…</p>}>
        <CvBuilder
          key={session.userId}
          session={session}
          cvs={cvs}
          profile={profile}
          autoPrefillProfile={!editingDraft && !initialBuilderDoc && profile !== undefined}
          initialDraft={editingDraft}
          initialDoc={initialBuilderDoc}
          initialReferencePdfBytes={referencePdf?.bytes ?? null}
          initialReferencePdfTitle={referencePdf?.title}
          onDraftSaved={(saved) => {
            setEditingDraft(saved);
            setInitialBuilderDoc(null);
            setServerDrafts((current) => [saved, ...current.filter((item) => item.draftId !== saved.draftId)]);
          }}
          onProfileUpdated={onProfileUpdated}
          onCvUploaded={() => void loadCvs()}
          onSwitchToOverlayEditor={(bytes, docTitle) => {
            setBuilderOpen(false);
            setOverlayEditor({ initialBytes: bytes, initialTitle: docTitle || "CV chỉnh sửa PDF trực tiếp" });
          }}
          onClose={() => {
            setBuilderOpen(false);
            setInitialBuilderDoc(null);
            setReferencePdf(null);
          }}
          onLogout={onLogout}
        />
      </Suspense>}

      {overlayEditor && <Suspense fallback={<p role="status">Đang mở trình sửa file PDF…</p>}>
        <PdfOverlayEditor
          session={session}
          initialBytes={overlayEditor.initialBytes}
          initialTitle={overlayEditor.initialTitle}
          onCvUploaded={() => {
            void loadCvs();
            setUploadMessage("Đã lưu phiên bản CV PDF chỉnh sửa vào thư viện.");
          }}
          onClose={() => setOverlayEditor(null)}
          onLogout={onLogout}
        />
      </Suspense>}
    </div>
  );
}
