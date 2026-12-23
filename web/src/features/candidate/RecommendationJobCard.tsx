import { useState } from "react";
import {
  BanknoteIcon,
  BookmarkIcon,
  ClockIcon,
  LayersIcon,
  MapPinIcon
} from "../../shared/components/Icon";
import { Badge, Button } from "../../shared/ui";
import { MatchBreakdown } from "../application/MatchBreakdown";
import { MatchRating } from "../application/MatchRating";
import { CompanyLogo } from "../public/CompanyLogo";
import { resolveCompanyMeta } from "../public/companyData";
import {
  deadlineRemainingLabel,
  employmentTypeLabel,
  formatJobLocation,
  formatSalary,
  publishedLabel,
  seniorityLabel,
  workModeLabel
} from "../public/jobPresentation";
import { useSavedJobs } from "../public/savedJobs";
import { PublicJob } from "../public/types";
import { applicationStatusLabel } from "./candidateJobTypes";
import { JobRecommendationItem } from "./recommendationTypes";

type Props = {
  recommendation: JobRecommendationItem;
  job: PublicJob;
  existingApplication?: { applicationId: string; status: string } | null;
  onOpenJob: (jobId: string) => void;
  onOpenCompany: (companyId: string) => void;
  onApply: (job: PublicJob) => void;
  onViewApplication: (applicationId: string) => void;
  onPreviewCvPage?: (page: number) => void;
};

export function RecommendationJobCard({
  recommendation,
  job,
  existingApplication,
  onOpenJob,
  onOpenCompany,
  onApply,
  onViewApplication,
  onPreviewCvPage
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const { savedIds, toggleSaved } = useSavedJobs();
  const isSaved = Boolean(savedIds[job.jobId]);
  const meta = resolveCompanyMeta(job.companyId, job.companyName);
  const deadlineLabel = deadlineRemainingLabel(job.applicationDeadline);
  const { summary } = recommendation;

  return (
    <article className="space-y-3 px-4 py-5 sm:px-6">
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <span
            aria-label={`Xếp hạng ${recommendation.rank}`}
            className="pt-1 text-xs font-bold text-ink-400 tabular-nums-kpi shrink-0"
          >
            #{recommendation.rank}
          </span>
          <CompanyLogo
            src={job.companyLogo || meta.logo}
            name={job.companyName || meta.shortName}
            className="h-12 w-12 rounded-md shrink-0"
          />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="space-y-0.5">
              <h3 className="text-base sm:text-lg font-bold text-ink-900 m-0 leading-snug">
                <button
                  type="button"
                  onClick={() => onOpenJob(job.jobId)}
                  className="text-left font-bold text-ink-900 hover:text-brand-700 bg-transparent border-0 p-0 cursor-pointer"
                >
                  {job.title}
                </button>
              </h3>
              <button
                type="button"
                onClick={() => onOpenCompany(job.companyId)}
                className="text-xs sm:text-sm font-medium text-ink-600 hover:text-brand-700 bg-transparent border-0 p-0 cursor-pointer text-left"
              >
                {job.companyName || meta.shortName}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs sm:text-sm text-ink-600">
              <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                <BanknoteIcon size={14} className="text-emerald-600 shrink-0" aria-hidden="true" />
                <span>{formatSalary(job)}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <MapPinIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                <span>{formatJobLocation(job)}</span>
              </span>
              {workModeLabel(job.workMode) && (
                <span className="inline-flex items-center gap-1">
                  <ClockIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                  <span>{workModeLabel(job.workMode)}</span>
                </span>
              )}
              {employmentTypeLabel(job.employmentType) && (
                <Badge tone="neutral">{employmentTypeLabel(job.employmentType)}</Badge>
              )}
              {seniorityLabel(job.seniorityLevel) && (
                <span className="inline-flex items-center gap-1">
                  <LayersIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                  <span>{seniorityLabel(job.seniorityLevel)}</span>
                </span>
              )}
              <span className="text-xs text-ink-500">
                {deadlineLabel ? `${deadlineLabel} · ` : ""}
                {publishedLabel(job)}
              </span>
            </div>
          </div>
        </div>

        <div className="shrink-0 md:text-right space-y-1">
          <MatchRating match={recommendation} compact />
          {summary.totalRequiredSkills > 0 && (
            <small className="block text-xs text-ink-600 tabular-nums-kpi">
              Khớp {summary.matchedRequiredSkills}/{summary.totalRequiredSkills} kỹ năng bắt buộc
            </small>
          )}
        </div>
      </div>

      {recommendation.status === "DEGRADED" && (
        <p className="m-0 text-sm text-amber-900">Chưa đủ dữ liệu, kết quả chỉ mang tính tham khảo.</p>
      )}
      <div className="space-y-1 text-sm text-ink-700 [overflow-wrap:anywhere]">
        {summary.supportedSkills.length > 0 && (
          <p className="m-0"><span className="text-ink-500">Đã khớp</span> {summary.supportedSkills.join(", ")}</p>
        )}
        {summary.missingSkills.length > 0 && (
          <p className="m-0 text-amber-900">Chưa thấy trong CV: {summary.missingSkills.join(", ")}</p>
        )}
        {!!summary.uncertainSkills?.length && (
          <p className="m-0">Cần minh chứng: {summary.uncertainSkills.join(", ")}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-label={isSaved ? "Bỏ lưu công việc" : "Lưu công việc"}
            aria-pressed={isSaved}
            onClick={() => toggleSaved(job.jobId)}
            className={`inline-flex h-9 w-9 items-center justify-center rounded-md border transition-colors cursor-pointer ${
              isSaved
                ? "border-brand-300 bg-brand-50 text-brand-700"
                : "border-border-subtle bg-white text-ink-500 hover:border-brand-200 hover:text-brand-700"
            }`}
          >
            <BookmarkIcon size={16} filled={isSaved} aria-hidden="true" />
          </button>
          {existingApplication ? (
            <>
              <Badge tone="success">
                Đã ứng tuyển · {applicationStatusLabel(existingApplication.status)}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onViewApplication(existingApplication.applicationId)}
              >
                Xem đơn
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" onClick={() => onApply(job)}>
              Ứng tuyển với CV này
            </Button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          className="text-xs font-semibold text-brand-700 hover:text-brand-800 cursor-pointer bg-transparent border-0 p-0"
        >
          {expanded ? "Thu gọn phân tích" : "Xem phân tích chi tiết"}
        </button>
      </div>

      {expanded && (
        <div className="pt-2 border-t border-border-subtle">
          {summary.advice && (summary.missingSkills.length > 0 || !!summary.uncertainSkills?.length) && (
            <p className="mt-1 mb-3 text-sm text-ink-600">{summary.advice}</p>
          )}
          <MatchBreakdown match={recommendation} onViewCv={onPreviewCvPage} />
        </div>
      )}
    </article>
  );
}
