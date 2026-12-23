import { useState } from "react";
import { extractionNeedsManualReview, visibleQualityFlags } from "../../shared/components/ExternalAiConsent";
import { CheckCircleIcon, CvIcon, EyeIcon } from "../../shared/components/Icon";
import { RichTextContent } from "../../shared/components/richText";
import { useModalFocus } from "../../shared/components/useModalFocus";
import { Badge, Button, Card, ErrorBanner, cn } from "../../shared/ui";
import { Job, ParsedJd } from "./recruiterJobTypes";

const jdQualityFlagLabels: Record<string, string> = {
  JOB_SCOPED_SKILLS: "Có kỹ năng riêng ngoài danh mục chuẩn",
  UNCONFIRMED_JOB_SKILLS: "Còn kỹ năng chưa được xác nhận",
  NO_REQUIRED_SKILLS: "Chưa phát hiện kỹ năng bắt buộc",
  NO_SKILLS_DETECTED: "Chưa phát hiện kỹ năng từ JD",
  LOW_CONFIDENCE: "Độ tin cậy trích xuất thấp",
  EXPERIENCE_NOT_SPECIFIED: "Chưa nêu rõ số năm/tháng kinh nghiệm",
  MISSING_RESPONSIBILITIES: "Chưa trích xuất được trách nhiệm công việc",
  MANUAL_REVIEW_REQUIRED: "Cần nhà tuyển dụng kiểm tra thủ công",
};

type Props = {
  selectedRecord: Job;
  parsedJd: ParsedJd | null;
  parsedJdDraft: ParsedJd["payload"] | null;
  loadingParsedJd: boolean;
  parsedJdTimedOut?: boolean;
  reviewDirty: boolean;
  saving: boolean;
  message: string | null;
  error: string | null;
  canRecruit?: boolean;
  onAddSkill: (section: "requiredSkills" | "preferredSkills") => void;
  onUpdateSkill: (section: "requiredSkills" | "preferredSkills", index: number, raw: string) => void;
  onRemoveSkill: (section: "requiredSkills" | "preferredSkills", index: number) => void;
  onUpdateExperienceMonths: (months: number | null) => void;
  onSaveParsedJd: () => void;
  onSaveAndConfirmParsedJd: () => void;
  onBackToEditor?: () => void;
  onContinueToPreview?: () => void;
  onRetryParsedJd?: () => void;
};

export function RecruiterJdReview({
  selectedRecord,
  parsedJd,
  parsedJdDraft,
  loadingParsedJd,
  parsedJdTimedOut = false,
  reviewDirty,
  saving,
  message,
  error,
  canRecruit = true,
  onAddSkill,
  onUpdateSkill,
  onRemoveSkill,
  onUpdateExperienceMonths,
  onSaveParsedJd,
  onSaveAndConfirmParsedJd,
  onBackToEditor,
  onContinueToPreview,
  onRetryParsedJd
}: Props) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceModalRef = useModalFocus<HTMLElement>(sourceOpen, () => setSourceOpen(false));
  const jdEditLocked = !canRecruit || parsedJd?.status === "CONFIRMED";
  return (
    <Card padding="lg" className="space-y-4">
      {error && <ErrorBanner tone="error" message={error} />}
      {message && <ErrorBanner tone="success" message={message} />}

      {selectedRecord.matchingSupported !== false && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
            <div className="flex items-center gap-2.5">
              <CvIcon size={18} className="text-brand-700 shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-base font-bold text-ink-900 m-0">Kiểm tra yêu cầu tuyển dụng</h3>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setSourceOpen(true)}>
                <EyeIcon size={14} aria-hidden="true" />
                <span>Xem nội dung JD gốc</span>
              </Button>
              <Badge
                tone={
                  parsedJd?.status === "CONFIRMED"
                    ? "success"
                    : parsedJd?.status === "PARSED"
                      ? "warning"
                      : "neutral"
                }
              >
                {loadingParsedJd
                  ? "Đang phân tích…"
                  : parsedJd?.status === "CONFIRMED"
                    ? "Đã xác nhận"
                    : parsedJd
                      ? "Cần kiểm tra"
                      : "Đang chờ phân tích"}
              </Badge>
            </div>
          </div>

            {!canRecruit && (
              <ErrorBanner
                tone="info"
                message="Bạn chỉ có quyền xem yêu cầu tuyển dụng; không thể chỉnh sửa hoặc xác nhận tiêu chí tuyển dụng."
              />
            )}

            {loadingParsedJd && !parsedJd && (
              <div role="status" className="rounded-lg border border-brand-200 bg-brand-50/50 p-4 text-sm text-ink-700 space-y-1">
                <p className="font-semibold text-brand-800 m-0">Hệ thống đang phân tích mô tả công việc…</p>
                <p className="text-xs text-ink-600 m-0">
                  Kỹ năng và yêu cầu kinh nghiệm sẽ tự động hiển thị ngay khi phân tích xong.
                </p>
              </div>
            )}

            {parsedJd && parsedJdDraft && (
              <div className="space-y-5">
                <details className="rounded-lg border border-border-subtle bg-slate-50/70 px-4 py-2.5 text-xs text-ink-700">
                  <summary className="cursor-pointer font-semibold text-ink-900">Chi tiết phân tích tự động</summary>
                  <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    <span>
                      <strong>Revision:</strong> v{parsedJd.revisionNumber}
                    </span>
                    <span>
                      <strong>Ngành:</strong> {parsedJdDraft.title.canonicalFamily ?? "OTHER"}
                    </span>
                    <span>
                      <strong>Cấp bậc:</strong> {parsedJdDraft.title.level ?? "—"}
                    </span>
                    <span>
                      <strong>Độ tin cậy AI:</strong> {Math.round(parsedJdDraft.overallConfidence * 100)}%
                    </span>
                  </div>
                </details>

                <p className="text-xs text-ink-600 m-0 leading-relaxed">
                  Kỹ năng mới được đề xuất riêng cho Job. Kiểm tra tên và nhóm yêu cầu trước khi xác nhận; danh mục kỹ năng chung không tự thay đổi.
                </p>

                {(["requiredSkills", "preferredSkills"] as const).map((section) => (
                  <div key={section} className="parsed-section space-y-2.5 rounded-lg border border-border-subtle bg-slate-50/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="text-xs font-bold uppercase tracking-wide text-ink-800">
                        {section === "requiredSkills" ? "Kỹ năng bắt buộc (Critical)" : "Kỹ năng ưu tiên (Preferred)"}
                      </strong>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={jdEditLocked}
                        onClick={() => onAddSkill(section)}
                      >
                        + Thêm kỹ năng
                      </Button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {parsedJdDraft.requirements[section].map((skill, index) => {
                        const isNew = skill.normalizationStatus !== "KNOWN";
                        return (
                          <div
                            key={`${section}-${index}`}
                            title={
                              isNew
                                ? parsedJd.status === "CONFIRMED"
                                  ? "Dùng cho Job này · đối chiếu tên chính xác"
                                  : "Kỹ năng mới · cần xác nhận cùng JD"
                                : undefined
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md border pl-2.5 pr-1.5 py-1 shadow-2xs transition-colors focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-500/20",
                              isNew ? "border-amber-300 bg-amber-50/40" : "border-border-strong bg-white"
                            )}
                          >
                            {isNew && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                            )}
                            <input
                              className="min-w-[3.5rem] max-w-[16rem] border-0 bg-transparent text-xs font-medium text-ink-900 focus:outline-none disabled:text-ink-500"
                              value={skill.raw}
                              size={Math.max(5, Math.min(28, (skill.raw || "").length + 1))}
                              disabled={jdEditLocked}
                              aria-label={`${section === "requiredSkills" ? "Kỹ năng bắt buộc" : "Kỹ năng ưu tiên"} ${index + 1}`}
                              onChange={(event) => onUpdateSkill(section, index, event.target.value)}
                              placeholder="Tên kỹ năng..."
                            />
                            <button
                              type="button"
                              aria-label="Xóa"
                              title={`Xóa ${skill.raw || "kỹ năng"}`}
                              disabled={jdEditLocked}
                              onClick={() => onRemoveSkill(section, index)}
                              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-rose-50 hover:text-rose-600 transition-colors cursor-pointer border-0 bg-transparent disabled:opacity-40"
                            >
                              <span aria-hidden="true" className="text-sm leading-none">×</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    {parsedJdDraft.requirements[section].some((skill) => skill.normalizationStatus !== "KNOWN") && (
                      <p className="text-[11px] text-ink-500 m-0 flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
                        <span>
                          {parsedJd.status === "CONFIRMED"
                            ? "Kỹ năng riêng của Job · đối chiếu tên chính xác."
                            : "Kỹ năng mới · cần xác nhận cùng JD."}
                        </span>
                      </p>
                    )}

                    {parsedJdDraft.requirements[section].length === 0 && (
                      <p className="text-xs text-ink-500 m-0">Không có kỹ năng trong mục này.</p>
                    )}
                  </div>
                ))}

                <div>
                  <label className="block text-xs font-semibold text-ink-700">
                    Kinh nghiệm liên quan tối thiểu (tháng)
                    <input
                      type="number"
                      min={0}
                      className="mt-1.5 block h-10 w-full max-w-xs rounded-md border border-border-strong bg-white px-3 text-sm text-ink-900 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-100"
                      disabled={jdEditLocked}
                      value={parsedJdDraft.requirements.minimumRelevantExperienceMonths ?? ""}
                      onChange={(event) =>
                        onUpdateExperienceMonths(
                          event.target.value === "" ? null : Math.max(0, Number(event.target.value))
                        )
                      }
                    />
                  </label>
                </div>

                {extractionNeedsManualReview(parsedJdDraft.qualityFlags) && (
                  <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 m-0">
                    Phân tích tự động chưa đầy đủ, vui lòng kiểm tra và bổ sung.
                  </p>
                )}

                {visibleQualityFlags(parsedJdDraft.qualityFlags).length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <strong>Cờ chất lượng JD:</strong>{" "}
                    {visibleQualityFlags(parsedJdDraft.qualityFlags)
                      .map((flag) => jdQualityFlagLabels[flag] ?? flag)
                      .join(", ")}
                  </div>
                )}

                {reviewDirty && (
                  <p role="status" className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-medium text-sky-800 m-0">
                    Có thay đổi chưa lưu — bấm &ldquo;Lưu &amp; Xác nhận tiêu chí&rdquo; để lưu và xác nhận ngay.
                  </p>
                )}

                {parsedJd.status === "PARSED" && (
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border-subtle pt-4">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button variant="primary" size="md" disabled={!canRecruit || saving} loading={saving} onClick={onSaveAndConfirmParsedJd}>
                        <CheckCircleIcon size={16} />{" "}
                        {reviewDirty ? "Lưu & Xác nhận tiêu chí" : "Xác nhận tiêu chí & Tiếp tục"}
                      </Button>
                      <Button variant="secondary" size="md" disabled={!canRecruit || saving || !reviewDirty} onClick={onSaveParsedJd}>
                        Lưu tạm
                      </Button>
                    </div>
                    {selectedRecord.status === "DRAFT" && onBackToEditor && (
                      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onBackToEditor}>
                        ← Quay lại chỉnh sửa
                      </Button>
                    )}
                  </div>
                )}

                {parsedJd.status === "CONFIRMED" && selectedRecord.status === "DRAFT" && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                    <p className="text-xs font-semibold text-emerald-800 m-0">
                      Tiêu chí tuyển dụng đã được xác nhận.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {onBackToEditor && (
                        <Button type="button" variant="ghost" size="sm" onClick={onBackToEditor}>
                          ← Quay lại chỉnh sửa
                        </Button>
                      )}
                      {onContinueToPreview && (
                        <Button type="button" variant="primary" size="sm" onClick={onContinueToPreview}>
                          Tiếp tục: Xem trước &amp; Đăng tin →
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {!parsedJd && !loadingParsedJd && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle bg-slate-50 p-3.5">
                <p className="text-sm text-ink-600 m-0">
                  {selectedRecord.jdProcessingStatus === "FAILED"
                    ? "Phân tích JD tự động không thành công. Hãy chỉnh sửa lại nội dung mô tả/yêu cầu hoặc bấm kiểm tra lại."
                    : parsedJdTimedOut
                      ? "Không nhận được kết quả phân tích JD sau thời gian chờ. Hệ thống có thể đang bận; bạn có thể kiểm tra lại hoặc quay lại chỉnh sửa."
                      : "Yêu cầu đang chờ phân tích. Bạn có thể bấm kiểm tra lại tại đây hoặc quay lại chỉnh sửa."}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedRecord.status === "DRAFT" && onBackToEditor && (
                    <Button type="button" variant="ghost" size="sm" onClick={onBackToEditor}>
                      ← Quay lại chỉnh sửa
                    </Button>
                  )}
                  {onRetryParsedJd && (
                    <Button type="button" variant="secondary" size="sm" disabled={loadingParsedJd} onClick={onRetryParsedJd}>
                      Kiểm tra lại
                    </Button>
                  )}
                </div>
              </div>
            )}
        </div>
      )}

      {sourceOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4"
          role="presentation"
        >
          <section
            ref={sourceModalRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="jd-source-modal-title"
            className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-lg border border-border-subtle bg-white shadow-dialog overflow-hidden outline-none"
          >
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-white px-5 py-4 shrink-0">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-500 m-0">
                  Nội dung JD gốc đã lưu · Bản {selectedRecord.jobVersionNumber}
                </p>
                <h3 id="jd-source-modal-title" className="text-base font-bold text-ink-900 m-0 mt-0.5 truncate">
                  {selectedRecord.title}
                </h3>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-modal-autofocus
                onClick={() => setSourceOpen(false)}
              >
                ✕ Đóng
              </Button>
            </header>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="space-y-1">
                <h4 className="text-xs font-semibold text-ink-600 m-0">Mô tả công việc</h4>
                <RichTextContent content={selectedRecord.description} className="text-ink-800" />
              </div>
              <div className="space-y-1 border-t border-border-subtle pt-4">
                <h4 className="text-xs font-semibold text-ink-600 m-0">Yêu cầu ứng viên</h4>
                <RichTextContent content={selectedRecord.requirementsText} className="text-ink-800" />
              </div>
              {selectedRecord.benefitsText && (
                <div className="space-y-1 border-t border-border-subtle pt-4">
                  <h4 className="text-xs font-semibold text-ink-600 m-0">Quyền lợi</h4>
                  <RichTextContent content={selectedRecord.benefitsText} className="text-ink-800" />
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </Card>
  );
}
