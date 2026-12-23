import { useEffect, useState } from "react";
import { ApiClientError, apiRequest } from "../../shared/api/client";
import { PageResult } from "../../shared/api/pagination";
import { Badge, Button, Card, ErrorBanner, Skeleton, cn, getMonogramAvatarClass, getMonogramInitials } from "../../shared/ui";
import { ApplicationMatch } from "../application/MatchBreakdown";
import {
  Application,
  ApplicationWithMatch,
  candidateDisplayName,
  statusTone,
  translateApplicationStatus
} from "./recruiterApplicationTypes";

type Props = {
  jobId: string;
  jobTitle: string;
  openings: number;
  accessToken: string;
  onOpenPipeline: () => void;
};

type JobAnalyticsResponse = {
  total: number;
  pending: number;
  currentSubmitted: number;
  currentUnderReview: number;
  reachedUnderReview: number;
  reachedShortlisted: number;
  rejected: number;
  withdrawn: number;
};

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

export function RecruiterJobAnalytics({ jobId, jobTitle, openings, accessToken, onOpenPipeline }: Props) {
  const [analytics, setAnalytics] = useState<JobAnalyticsResponse | null>(null);
  const [scoredApps, setScoredApps] = useState<ApplicationWithMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const [data, appPage] = await Promise.all([
          apiRequest<JobAnalyticsResponse>(`/api/v2/jobs/${encodeURIComponent(jobId)}/analytics`, { accessToken }),
          apiRequest<PageResult<Application>>(
            `/api/v2/recruiter/applications?jobId=${encodeURIComponent(jobId)}&page=0&size=40&sort=score`,
            { accessToken }
          ).catch(() => ({ items: [], total: 0, page: 0, size: 40 }))
        ]);
        if (!active) return;
        setAnalytics(data);

        const items = Array.isArray(appPage?.items) ? appPage.items : [];
        const enriched = await Promise.all(
          items.map(async (app): Promise<ApplicationWithMatch> => {
            if (app.matchingSupported === false || app.cvAccessGranted === false) {
              return { ...app, match: null };
            }
            try {
              const match = await apiRequest<ApplicationMatch>(`/api/v2/applications/${app.applicationId}/match`, {
                accessToken
              });
              return { ...app, match, matchState: "ready" };
            } catch {
              return { ...app, match: null, matchState: "waiting" };
            }
          })
        );
        if (active) setScoredApps(enriched);
      } catch (failure) {
        if (active) {
          setAnalytics(null);
          setScoredApps([]);
          setError(
            failure instanceof ApiClientError
              ? failure.error.message
              : "Không tải được báo cáo thống kê. Vui lòng thử lại."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [jobId, accessToken, attempt]);

  const total = analytics?.total ?? 0;
  const submitted = analytics?.currentSubmitted ?? 0;
  const underReview = analytics?.currentUnderReview ?? 0;
  const pending = analytics?.pending ?? 0;
  const reachedUnderReview = analytics?.reachedUnderReview ?? 0;
  const reachedShortlisted = analytics?.reachedShortlisted ?? 0;
  const rejected = analytics?.rejected ?? 0;
  const withdrawn = analytics?.withdrawn ?? 0;
  const conversionRate = pct(reachedShortlisted, total);

  const completedMatches = scoredApps.filter(
    (app) =>
      app.match &&
      app.match.status === "COMPLETED" &&
      Number.isFinite(app.match.finalScore) &&
      app.cvAccessGranted !== false
  );

  const starBuckets = [
    { stars: 5, label: "5★ (80–100)", min: 80, max: 100.1, barClass: "bg-emerald-600" },
    { stars: 4, label: "4★ (60–79)", min: 60, max: 80, barClass: "bg-brand-600" },
    { stars: 3, label: "3★ (40–59)", min: 40, max: 60, barClass: "bg-amber-500" },
    { stars: 2, label: "2★ (20–39)", min: 20, max: 40, barClass: "bg-orange-500" },
    { stars: 1, label: "1★ (0–19)", min: 0, max: 20, barClass: "bg-rose-500" }
  ].map((bucket) => {
    const count = completedMatches.filter(
      (app) => app.match!.finalScore >= bucket.min && app.match!.finalScore < bucket.max
    ).length;
    return {
      ...bucket,
      count,
      rate: pct(count, completedMatches.length)
    };
  });

  const topCandidates = [...completedMatches]
    .sort((a, b) => (b.match?.finalScore ?? 0) - (a.match?.finalScore ?? 0))
    .slice(0, 5);

  const kpis = [
    {
      label: "Hồ sơ đã nộp",
      value: total,
      note: `${openings} chỉ tiêu tuyển`
    },
    {
      label: "Chờ xử lý",
      value: pending,
      note: `${submitted} mới · ${underReview} đang xem xét`
    },
    {
      label: "Đã chọn lọc",
      value: reachedShortlisted,
      note: `Tỷ lệ: ${conversionRate}%`
    },
    {
      label: "Ứng viên / chỉ tiêu",
      value: total > 0 ? (total / Math.max(1, openings)).toFixed(1) : "0",
      note: "Số hồ sơ trên mỗi vị trí cần tuyển"
    }
  ];

  const funnelSteps = [
    { num: 1, name: "Đã nộp hồ sơ", val: total, rate: total > 0 ? 100 : 0, barClass: "bg-brand-600" },
    { num: 2, name: "Qua sơ loại", val: reachedUnderReview, rate: pct(reachedUnderReview, total), barClass: "bg-brand-500" },
    { num: 3, name: "Đã chọn lọc", val: reachedShortlisted, rate: conversionRate, barClass: "bg-emerald-600" }
  ];

  return (
    <Card as="section" padding="lg" className="space-y-6" aria-label="Báo cáo thống kê tin tuyển dụng">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
        <h3 className="text-lg font-bold text-ink-900 m-0">Báo cáo thống kê: {jobTitle}</h3>
        <Button variant="primary" size="sm" onClick={onOpenPipeline}>
          Xem danh sách ứng viên
        </Button>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : error ? (
        <ErrorBanner
          tone="error"
          message={error}
          action={
            <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((v) => v + 1)}>
              Thử lại
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {kpis.map((item) => (
              <div key={item.label} className="min-w-0 py-1 lg:border-l lg:border-border-subtle lg:pl-5 lg:first:border-0 lg:first:pl-0">
                <span className="block text-xs font-medium text-ink-500">{item.label}</span>
                <strong className="mt-1.5 block text-2xl font-bold text-ink-900 tabular-nums-kpi">
                  {item.value}
                </strong>
                <span className="mt-1 block text-xs text-ink-500">{item.note}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 border-t border-border-subtle pt-5">
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-ink-900 m-0">Hồ sơ theo từng vòng</h4>
                <span className="text-xs text-ink-500">Số liệu cộng dồn</span>
              </div>

              <div className="space-y-3">
                {funnelSteps.map((step) => (
                  <div key={step.num} className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[145px_1fr_auto] items-center gap-3 text-xs">
                    <span className="font-medium text-ink-700 truncate">
                      {step.num}. {step.name}
                    </span>
                    <div className="hidden sm:block h-2 w-full overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className={`h-full rounded-full ${step.barClass}`}
                        style={{ width: `${step.val > 0 ? Math.max(step.rate, 4) : 0}%` }}
                      />
                    </div>
                    <span className="text-right font-semibold text-ink-700 tabular-nums-kpi whitespace-nowrap">
                      {step.val} ({step.rate}%)
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-3 text-xs text-ink-600">
                <span className="font-semibold text-ink-700">Hồ sơ dừng quy trình</span>
                <div className="flex flex-wrap items-center gap-4 tabular-nums-kpi">
                  <span>
                    Đã từ chối: <strong className="text-ink-900">{rejected}</strong> ({pct(rejected, total)}%)
                  </span>
                  <span>
                    Ứng viên rút: <strong className="text-ink-900">{withdrawn}</strong> ({pct(withdrawn, total)}%)
                  </span>
                </div>
              </div>
            </div>

            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-ink-900 m-0">Phân bố điểm phù hợp AI</h4>
                <span className="text-xs text-ink-500 tabular-nums-kpi">
                  {completedMatches.length > 0 ? `${completedMatches.length} hồ sơ có điểm` : "Chưa có dữ liệu điểm"}
                </span>
              </div>

              {completedMatches.length === 0 ? (
                <p className="text-xs text-ink-500 m-0 py-3">
                  Biểu đồ sẽ hiển thị khi có hồ sơ được chấm điểm.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {starBuckets.map((bucket) => (
                    <div key={bucket.stars} className="grid grid-cols-[100px_1fr_76px] items-center gap-3 text-xs">
                      <span className="font-medium text-ink-700 tabular-nums-kpi">{bucket.label}</span>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                        <div
                          className={`h-full rounded-full ${bucket.barClass}`}
                          style={{ width: `${bucket.count > 0 ? Math.max(bucket.rate, 4) : 0}%` }}
                        />
                      </div>
                      <span className="text-right font-semibold text-ink-700 tabular-nums-kpi whitespace-nowrap">
                        {bucket.count} ({bucket.rate}%)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {topCandidates.length > 0 && (
            <div className="border-t border-border-subtle pt-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-ink-900 m-0">Hồ sơ có điểm phù hợp cao nhất</h4>
                <button
                  type="button"
                  onClick={onOpenPipeline}
                  className="text-xs font-semibold text-brand-700 hover:text-brand-800 bg-transparent border-0 p-0 cursor-pointer"
                >
                  Xem tất cả
                </button>
              </div>
              <div className="divide-y divide-border-subtle">
                {topCandidates.map((app) => {
                  const name = candidateDisplayName(app);
                  const score = Math.round(app.match?.finalScore ?? 0);
                  return (
                    <div key={app.applicationId} className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={cn(
                            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                            getMonogramAvatarClass(name)
                          )}
                        >
                          {getMonogramInitials(name)}
                        </span>
                        <div className="min-w-0">
                          <strong className="block text-sm font-semibold text-ink-900 truncate">{name}</strong>
                          {app.candidateHeadline && (
                            <span className="block text-xs text-ink-500 truncate">{app.candidateHeadline}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge tone={statusTone(app.status)}>{translateApplicationStatus(app.status)}</Badge>
                        <span className="inline-flex items-center rounded-md bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-800 tabular-nums-kpi">
                          {score}/100
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
