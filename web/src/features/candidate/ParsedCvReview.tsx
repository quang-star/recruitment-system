import { EyeIcon } from "../../shared/components/Icon";
import { Badge, Button, Card, ErrorBanner, cn } from "../../shared/ui";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import {
  CvDetails,
  CvDetailsEditor,
  CvEntryRemoveButton,
  CvSectionHeader,
  cvFormInputClass,
  cvFormLabelClass,
  cvFormTextareaClass
} from "./CvDetailsEditor";

export type ParsedSkill = {
  raw: string;
  canonicalSkillId?: string | null;
  normalizationStatus?: string;
  evidenceIds: string[];
  confidence?: number;
};

export type ParsedExperience = {
  titleRaw: string;
  titleCanonical: string | null;
  companyRedacted: string | null;
  startMonth: string | null;
  endMonth: string | null;
  isCurrent: boolean;
  responsibilities: string[];
  skillIds: string[];
  evidenceIds: string[];
  confidence: number;
};

export type ParsedSpellingWarning = {
  kind: "SKILL_TYPO" | "COMMON_TYPO" | "REPEATED_WORD" | string;
  section: string;
  page?: number | null;
  token: string;
  suggestion?: string | null;
  fromOcr?: boolean;
};

export type ParsedCvPayload = CvDetails & {
  skills: ParsedSkill[];
  experiences: ParsedExperience[];
  summary: {
    totalExperienceMonths: number;
    overallConfidence?: number;
    qualityFlags?: string[];
  };
  spellingWarnings?: ParsedSpellingWarning[];
};

export type ParsedCvReviewData = {
  revisionId: string;
  revisionNumber: number;
  cvVersionId: string;
  status: string;
  payload: ParsedCvPayload;
};

type Props = {
  review: ParsedCvReviewData;
  draft: ParsedCvPayload;
  dirty: boolean;
  saving: boolean;
  confirming: boolean;
  onDraftChange: (next: ParsedCvPayload) => void;
  onSave: () => void;
  onDiscard?: () => void;
  onConfirm: () => void;
  onClose: () => void;
  onPreviewPdf?: () => void;
  onRecommendJobs?: () => void;
};

const sectionLabels: Record<string, string> = {
  SUMMARY: "Giới thiệu / Mục tiêu",
  SKILLS: "Kỹ năng",
  EXPERIENCE: "Kinh nghiệm làm việc",
  PROJECTS: "Dự án",
  EDUCATION: "Học vấn",
  LANGUAGES: "Ngoại ngữ",
  CERTIFICATES: "Chứng chỉ",
  ACTIVITIES: "Hoạt động / Giải thưởng",
  GENERAL: "Nội dung CV"
};

function formatExperienceDuration(months: number): string {
  const years = Math.floor(months / 12);
  const rem = months % 12;
  if (years === 0) return `${rem} tháng`;
  if (rem === 0) return `${years} năm`;
  return `${years} năm ${rem} tháng`;
}

export function ParsedCvReview({
  review,
  draft,
  dirty,
  saving,
  confirming,
  onDraftChange,
  onSave,
  onDiscard,
  onConfirm,
  onClose,
  onPreviewPdf,
  onRecommendJobs
}: Props) {
  const locked = review.status === "CONFIRMED" || saving || confirming;
  const incompleteFlags = ["EXTERNAL_AI_LIMIT_REACHED", "EXTERNAL_AI_NOT_CONFIGURED", "LOCAL_FALLBACK"];
  const hasIncompleteAnalysis = (review.payload.summary?.qualityFlags ?? []).some(
    (flag) => incompleteFlags.includes(flag) || flag.startsWith("EXTERNAL_AI_")
  );
  const spellingWarnings = review.payload.spellingWarnings ?? [];
  const totalMonths = Number.isFinite(draft.summary.totalExperienceMonths)
    ? Math.max(0, draft.summary.totalExperienceMonths)
    : 0;

  return (
    <Card padding="lg" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-border-subtle">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-lg font-bold tracking-tight text-ink-900 m-0">
              Thông tin CV trích xuất
            </h3>
            <Badge tone={review.status === "CONFIRMED" ? "success" : "info"}>
              {review.status === "CONFIRMED" ? "Bản phân tích đã khóa" : "Chờ kiểm tra"}
            </Badge>
          </div>
          <p className="m-0 text-xs text-ink-500">
            Kiểm tra và chỉnh sửa thông tin trích xuất trước khi xác nhận để dùng ứng tuyển.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onPreviewPdf && (
            <Button type="button" variant="secondary" size="sm" onClick={onPreviewPdf}>
              <EyeIcon size={14} aria-hidden="true" />
              <span>Xem CV gốc (PDF)</span>
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Đóng bản phân tích
          </Button>
        </div>
      </div>

      {hasIncompleteAnalysis && (
        <ErrorBanner
          tone="warning"
          message="Phân tích tự động chưa đầy đủ, vui lòng kiểm tra và bổ sung."
        />
      )}

      {spellingWarnings.length > 0 && (
        <div
          className="rounded-lg border border-amber-200 bg-amber-50/75 px-4 py-3 space-y-2"
          role="region"
          aria-label="Gợi ý kiểm tra chính tả"
        >
          <div className="space-y-0.5">
            <strong className="block text-sm font-bold text-amber-950">
              Gợi ý kiểm tra chính tả ({spellingWarnings.length})
            </strong>
            <p className="text-xs text-amber-900 m-0">
              Chỉ hỏi lại để bạn tự dò trên bản CV gốc; hệ thống không tự sửa dữ liệu và không ảnh hưởng việc xác nhận.
            </p>
          </div>
          <ul className="space-y-1 pl-4 m-0 text-xs text-amber-950 list-disc">
            {spellingWarnings.map((warning, index) => {
              const sectionLabel = sectionLabels[warning.section] ?? "Nội dung CV";
              return (
                <li key={`${warning.section}-${warning.kind}-${warning.token}-${index}`} className="leading-relaxed">
                  <strong>
                    Mục {sectionLabel}
                    {warning.page ? ` (Trang ${warning.page})` : ""}:
                  </strong>{" "}
                  {warning.kind === "REPEATED_WORD" ? (
                    <>Lặp từ &ldquo;{warning.token}&rdquo; — kiểm tra lại có bị gõ thừa không?</>
                  ) : warning.suggestion ? (
                    <>
                      &ldquo;{warning.token}&rdquo; — có phải bạn muốn viết{" "}
                      <strong>&ldquo;{warning.suggestion}&rdquo;</strong>?
                    </>
                  ) : (
                    <>Kiểm tra lại từ &ldquo;{warning.token}&rdquo;.</>
                  )}
                  {warning.fromOcr && (
                    <span className="text-amber-800"> (có thể do nhận dạng OCR từ bản scan)</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <fieldset disabled={locked} className="space-y-6 border-0 p-0 m-0">
        <section className="space-y-3">
          <CvSectionHeader
            title="Kỹ năng"
            count={draft.skills.length}
            addLabel="Thêm kỹ năng"
            onAdd={() =>
              onDraftChange({
                ...draft,
                skills: [...draft.skills, { raw: "", normalizationStatus: "UNKNOWN", evidenceIds: [], confidence: 1 }]
              })
            }
          />

          {draft.skills.length === 0 ? (
            <p className="m-0 text-xs text-ink-500">Chưa có kỹ năng nào được trích xuất.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {draft.skills.map((skill, index) => {
                const isUnknown = skill.normalizationStatus !== "KNOWN";
                return (
                  <div
                    key={index}
                    title={
                      isUnknown
                        ? "Chưa vào danh mục chung · có thể đối chiếu tên chính xác với yêu cầu Job đã xác nhận khi có bằng chứng CV."
                        : undefined
                    }
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border pl-2.5 pr-1.5 py-1 shadow-2xs transition-colors focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-500/20",
                      isUnknown ? "border-amber-300 bg-amber-50/40" : "border-border-strong bg-white"
                    )}
                  >
                    {isUnknown && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                    )}
                    <input
                      aria-label={`Kỹ năng ${index + 1}`}
                      value={skill.raw}
                      maxLength={240}
                      size={Math.max(5, Math.min(28, (skill.raw || "").length + 1))}
                      onChange={(event) =>
                        onDraftChange({
                          ...draft,
                          skills: draft.skills.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, raw: event.target.value } : item
                          )
                        })
                      }
                      className="min-w-[3.5rem] max-w-[16rem] border-0 bg-transparent text-xs font-medium text-ink-900 focus:outline-none disabled:text-ink-500"
                    />
                    <button
                      type="button"
                      aria-label={`Xóa kỹ năng ${skill.raw || index + 1}`}
                      disabled={locked}
                      onClick={() =>
                        onDraftChange({
                          ...draft,
                          skills: draft.skills.filter((_, itemIndex) => itemIndex !== index)
                        })
                      }
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-rose-50 hover:text-rose-600 transition-colors cursor-pointer border-0 bg-transparent disabled:opacity-40"
                    >
                      <span aria-hidden="true" className="text-sm leading-none">×</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {draft.skills.some((skill) => skill.normalizationStatus !== "KNOWN") && (
            <p className="text-xs text-ink-500 m-0 flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
              <span>Chưa vào danh mục chung · vẫn đối chiếu được khi trùng tên với yêu cầu công việc.</span>
            </p>
          )}
        </section>

        <section className="border-t border-border-subtle pt-6 space-y-3.5">
          <CvSectionHeader
            title="Kinh nghiệm"
            count={draft.experiences.length}
            addLabel="Thêm kinh nghiệm"
            onAdd={() =>
              onDraftChange({
                ...draft,
                experiences: [
                  ...draft.experiences,
                  {
                    titleRaw: "",
                    titleCanonical: null,
                    companyRedacted: null,
                    startMonth: null,
                    endMonth: null,
                    isCurrent: false,
                    responsibilities: [],
                    skillIds: [],
                    evidenceIds: [],
                    confidence: 1
                  }
                ]
              })
            }
          />

          {draft.experiences.length === 0 ? (
            <p className="m-0 text-xs text-ink-500">Chưa có kinh nghiệm làm việc nào được trích xuất.</p>
          ) : (
            <div className="divide-y divide-border-subtle">
              {draft.experiences.map((experience, index) => (
                <div key={index} className="py-4 first:pt-1 last:pb-0 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink-600">Kinh nghiệm {index + 1}</span>
                    <CvEntryRemoveButton
                      ariaLabel={`Xóa kinh nghiệm ${index + 1}`}
                      onClick={() =>
                        onDraftChange({
                          ...draft,
                          experiences: draft.experiences.filter((_, itemIndex) => itemIndex !== index)
                        })
                      }
                    />
                  </div>
                  <label className={cvFormLabelClass}>
                    Chức danh<span className="sr-only"> {index + 1}</span>
                    <input
                      value={experience.titleRaw}
                      maxLength={240}
                      placeholder="Ví dụ: Kỹ sư Backend"
                      onChange={(event) =>
                        onDraftChange({
                          ...draft,
                          experiences: draft.experiences.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, titleRaw: event.target.value } : item
                          )
                        })
                      }
                      className={cvFormInputClass}
                    />
                  </label>
                  <label className={cvFormLabelClass}>
                    Trách nhiệm<span className="sr-only"> {index + 1}</span>
                    <AutoGrowTextarea
                      rows={3}
                      value={experience.responsibilities.join("\n")}
                      placeholder="Mỗi trách nhiệm một dòng"
                      onChange={(event) =>
                        onDraftChange({
                          ...draft,
                          experiences: draft.experiences.map((item, itemIndex) =>
                            itemIndex === index
                              ? {
                                  ...item,
                                  responsibilities: event.target.value === "" ? [] : event.target.value.split("\n")
                                }
                              : item
                          )
                        })
                      }
                      className={cn(cvFormTextareaClass, "min-h-[5.5rem]")}
                    />
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,12rem)_minmax(0,12rem)_auto] gap-3 items-end">
                    <label className={cvFormLabelClass}>
                      Bắt đầu công việc<span className="sr-only"> {index + 1}</span>
                      <input
                        type="month"
                        value={experience.startMonth ?? ""}
                        onChange={(event) =>
                          onDraftChange({
                            ...draft,
                            experiences: draft.experiences.map((item, i) =>
                              i === index ? { ...item, startMonth: event.target.value || null } : item
                            )
                          })
                        }
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className={cvFormLabelClass}>
                      Kết thúc công việc<span className="sr-only"> {index + 1}</span>
                      <input
                        type="month"
                        disabled={experience.isCurrent}
                        min={experience.startMonth ?? undefined}
                        value={experience.endMonth ?? ""}
                        onChange={(event) =>
                          onDraftChange({
                            ...draft,
                            experiences: draft.experiences.map((item, i) =>
                              i === index ? { ...item, endMonth: event.target.value || null } : item
                            )
                          })
                        }
                        className={cvFormInputClass}
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs font-medium text-ink-700 h-9 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={experience.isCurrent}
                        onChange={(event) =>
                          onDraftChange({
                            ...draft,
                            experiences: draft.experiences.map((item, i) =>
                              i === index
                                ? {
                                    ...item,
                                    isCurrent: event.target.checked,
                                    endMonth: event.target.checked ? null : item.endMonth
                                  }
                                : item
                            )
                          })
                        }
                        className="h-4 w-4 accent-brand-600"
                      />
                      <span>
                        Đang làm việc<span className="sr-only"> {index + 1}</span>
                      </span>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-border-subtle/70 flex flex-wrap items-end gap-3">
            <label className={cn(cvFormLabelClass, "w-52")}>
              Tổng số tháng kinh nghiệm
              <input
                type="number"
                min={0}
                value={draft.summary.totalExperienceMonths}
                onChange={(event) =>
                  onDraftChange({
                    ...draft,
                    summary: {
                      ...draft.summary,
                      totalExperienceMonths: Math.max(0, Number.parseInt(event.target.value || "0", 10) || 0)
                    }
                  })
                }
                className={cn(cvFormInputClass, "tabular-nums-kpi")}
              />
            </label>
            {totalMonths > 0 && (
              <span className="text-xs text-ink-500 h-9 inline-flex items-center">
                (≈ {formatExperienceDuration(totalMonths)})
              </span>
            )}
          </div>
        </section>

        <CvDetailsEditor value={draft} onChange={(patch) => onDraftChange({ ...draft, ...patch })} />
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border-subtle">
        <div className="min-w-0">
          {dirty && (
            <p className="text-xs font-medium text-amber-800 m-0" role="status">
              Bạn có thay đổi chưa lưu. Lưu thay đổi trước khi xác nhận.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {dirty && onDiscard && (
            <Button type="button" variant="ghost" onClick={onDiscard} disabled={locked}>
              Hủy thay đổi
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onSave} disabled={locked || !dirty}>
            {saving ? "Đang lưu…" : "Lưu thay đổi"}
          </Button>
          {review.status === "CONFIRMED" ? (
            <>
              <Badge tone="success">Đã xác nhận</Badge>
              {onRecommendJobs && (
                <Button type="button" size="sm" onClick={onRecommendJobs}>
                  Gợi ý việc làm phù hợp
                </Button>
              )}
            </>
          ) : (
            <Button type="button" onClick={onConfirm} disabled={confirming || saving || dirty}>
              {confirming ? "Đang xác nhận…" : "Xác nhận bản phân tích"}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
