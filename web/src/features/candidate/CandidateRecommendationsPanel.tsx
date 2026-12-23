import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ApiClientError, apiRequest } from "../../shared/api/client";
import { PageResult } from "../../shared/api/pagination";
import { AuthSession } from "../../shared/auth/session";
import { CvPreviewModal } from "../../shared/components/CvPreviewModal";
import { EyeIcon, JobsIcon } from "../../shared/components/Icon";
import { EnsureRouter, routes, useSafeNavigate } from "../../shared/router";
import { Badge, Button, Card, CardContent, EmptyState, ErrorBanner, PageHeader, Skeleton } from "../../shared/ui";
import { CompanyInfo, PublicCompany, mapCompanyRecord, resolveCompanyMeta, setLoadedCompaniesCache } from "../public/companyData";
import { JobDiscovery, PublicJob } from "../public/types";
import { CandidateCvRecord } from "./CandidateCvPanel";
import { CandidateJobsPanel } from "./CandidateJobsPanel";
import { pendingCvStatuses } from "./cvStatus";
import { RecommendationJobCard } from "./RecommendationJobCard";
import {
  EnrichedRecommendation,
  JobRecommendationsResponse,
  recommendationErrorMessage
} from "./recommendationTypes";

type CandidateApplicationSummary = {
  applicationId: string;
  jobId: string;
  status: string;
};

const recommendationLimit = 20;

async function loadRankedJobs(
  payload: Record<string, unknown>,
  accessToken: string,
  signal: AbortSignal,
  excluded: Record<string, unknown> | null
) {
  const items: JobRecommendationsResponse["items"] = [];
  const seen = new Set<string>();
  // Older v2 services reject offset even when it is zero. Request room for
  // previously applied jobs before falling back to subsequent pages.
  const firstLimit = Math.min(50, recommendationLimit + Object.keys(excluded ?? {}).length);
  let offset = 0;
  while (true) {
    signal.throwIfAborted();
    const response = await apiRequest<JobRecommendationsResponse>("/api/v2/matching-requests/recommendations", {
      method: "POST",
      accessToken,
      signal,
      body: JSON.stringify(offset === 0 ? { ...payload, limit: firstLimit } : { ...payload, limit: 50, offset })
    });
    for (const item of response.items) {
      if (excluded?.[item.jobId] || seen.has(item.jobId)) continue;
      seen.add(item.jobId);
      items.push(item);
      if (items.length === recommendationLimit) break;
    }
    offset += response.items.length;
    if (!response.items.length || items.length === recommendationLimit || offset >= response.totalMatchedCount) {
      return { ...response, items };
    }
  }
}

type Props = {
  session: AuthSession;
  onOpenCvLibrary: () => void;
  onOpenJob: (jobId: string) => void;
  onOpenCompany: (companyId: string) => void;
  onLogout?: () => void;
};

const selectClass =
  "h-10 w-full rounded-md border border-border-strong bg-white px-3 text-sm text-ink-900 focus:border-brand-600 focus:outline-none";

function CandidateRecommendationsPanelInner({
  session,
  onOpenCvLibrary,
  onOpenJob,
  onOpenCompany,
  onLogout
}: Props) {
  const location = useLocation();
  const navigate = useSafeNavigate();
  const initialCvParam = new URLSearchParams(location.search).get("cv") ?? "";

  const [cvs, setCvs] = useState<CandidateCvRecord[]>([]);
  const [loadingCvs, setLoadingCvs] = useState(true);
  const [cvError, setCvError] = useState<string | null>(null);
  const [selectedCvId, setSelectedCvId] = useState(initialCvParam);

  const [discovery, setDiscovery] = useState<JobDiscovery>({ locations: [], categories: [] });
  const [companies, setCompanies] = useState<CompanyInfo[]>([]);
  const [applicationsByJobId, setApplicationsByJobId] = useState<
    Record<string, { applicationId: string; status: string }>
  >({});

  const [filterLocation, setFilterLocation] = useState("");
  const [filterWorkMode, setFilterWorkMode] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [hideApplied, setHideApplied] = useState(false);
  const [includeDegraded, setIncludeDegraded] = useState(false);

  const [loadingRecommendations, setLoadingRecommendations] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [recResponse, setRecResponse] = useState<JobRecommendationsResponse | null>(null);
  const [rankedJobs, setRankedJobs] = useState<PublicJob[]>([]);
  const visibleItems = useMemo(() => {
    const jobMap = new Map(rankedJobs.map((job) => [job.jobId, job]));
    const items: EnrichedRecommendation[] = [];
    for (const recommendation of recResponse?.items ?? []) {
      const job = jobMap.get(recommendation.jobId);
      if (!job || job.jobVersionId !== recommendation.jobVersionId) continue;
      const meta = resolveCompanyMeta(job.companyId, job.companyName, companies);
      items.push({
        recommendation,
        job: {
          ...job,
          companyName: meta.shortName || job.companyName,
          companyLogo: job.companyLogo || meta.logo
        }
      });
    }
    return items;
  }, [rankedJobs, recResponse, companies]);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);

  const [previewCvPage, setPreviewCvPage] = useState<number | undefined>(undefined);
  const [previewCvOpen, setPreviewCvOpen] = useState(false);
  const [applyJobId, setApplyJobId] = useState<string | null>(null);
  const [applyBanner, setApplyBanner] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const recRequestSeq = useRef(0);
  const recController = useRef<AbortController | null>(null);
  const applicationController = useRef<AbortController | null>(null);
  const excludedJobs = hideApplied ? applicationsByJobId : null;

  const loadApplications = useCallback(async () => {
    applicationController.current?.abort();
    const controller = new AbortController();
    applicationController.current = controller;
    try {
      const next: Record<string, { applicationId: string; status: string }> = {};
      for (let index = 0; ; index++) {
        const page = await apiRequest<PageResult<CandidateApplicationSummary>>(
          `/api/v2/candidate/applications?page=${index}&size=100`,
          { accessToken: session.accessToken, signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        for (const app of page.items ?? []) {
          next[app.jobId] ??= { applicationId: app.applicationId, status: app.status };
        }
        if (!page.items?.length || !page.size || (index + 1) * page.size >= page.total) break;
      }
      setApplicationsByJobId(next);
      setHistoryUnavailable(false);
    } catch {
      if (controller.signal.aborted) return;
      setHideApplied(false);
      setHistoryUnavailable(true);
    }
  }, [session.accessToken]);

  const loadCvs = useCallback(async () => {
    setLoadingCvs(true);
    setCvError(null);
    try {
      const items = await apiRequest<CandidateCvRecord[]>("/api/v2/cvs", {
        accessToken: session.accessToken
      });
      const active = items.filter((item) => item.status === "ACTIVE");
      setCvs(active);
      const confirmed = active.filter((item) => item.activeVersion?.processingStatus === "CONFIRMED");
      setSelectedCvId((current) => {
        const preferred = current || initialCvParam;
        if (preferred && confirmed.some((item) => item.cvId === preferred)) return preferred;
        return confirmed[0]?.cvId ?? "";
      });
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.status === 401) {
        onLogout?.();
        return;
      }
      setCvError(
        failure instanceof ApiClientError
          ? failure.error.message
          : "Chưa tải được danh sách CV của bạn."
      );
    } finally {
      setLoadingCvs(false);
    }
  }, [initialCvParam, onLogout, session.accessToken]);

  useEffect(() => {
    void loadCvs();
    void loadApplications();
    let active = true;
    void Promise.all([
      apiRequest<JobDiscovery>("/api/v2/public/jobs/discovery").catch(() => ({
        locations: [],
        categories: []
      })),
      apiRequest<PublicCompany[]>("/api/v2/public/companies").catch(() => [] as PublicCompany[])
    ]).then(([discoveryData, companyRows]) => {
      if (!active) return;
      if (Array.isArray(discoveryData.locations) && Array.isArray(discoveryData.categories)) {
        setDiscovery(discoveryData);
      }
      if (Array.isArray(companyRows)) {
        const mapped = companyRows.map((company) => mapCompanyRecord(company, []));
        setLoadedCompaniesCache(mapped);
        setCompanies(mapped);
      }
    });
    return () => {
      active = false;
      applicationController.current?.abort();
    };
  }, [loadApplications, loadCvs]);

  const confirmedCvs = useMemo(
    () => cvs.filter((item) => item.activeVersion?.processingStatus === "CONFIRMED"),
    [cvs]
  );
  const unconfirmedCount = cvs.length - confirmedCvs.length;
  const processingCount = cvs.filter((item) =>
    pendingCvStatuses.includes(item.activeVersion?.processingStatus)
  ).length;
  const selectedCv = confirmedCvs.find((item) => item.cvId === selectedCvId) ?? null;

  useEffect(() => {
    recController.current?.abort();
    if (!selectedCv?.activeVersion?.cvVersionId) {
      setRecResponse(null);
      setRankedJobs([]);
      setRecError(null);
      setLoadingRecommendations(false);
      return;
    }

    const controller = new AbortController();
    recController.current = controller;
    const seq = ++recRequestSeq.current;
    setLoadingRecommendations(true);
    setRecError(null);

    const payload: Record<string, unknown> = {
      cvVersionId: selectedCv.activeVersion.cvVersionId,
      minScore,
      includeDegraded: minScore > 0 ? false : includeDegraded
    };
    if (filterLocation) payload.location = filterLocation;
    if (filterWorkMode) payload.workMode = filterWorkMode;

    void loadRankedJobs(payload, session.accessToken, controller.signal, excludedJobs)
      .then(async (response) => {
        if (controller.signal.aborted || seq !== recRequestSeq.current) return;
        setRecResponse(response);
        if (!response.items.length) {
          setRankedJobs([]);
          return;
        }
        const idsParam = response.items.map((item) => encodeURIComponent(item.jobId)).join(",");
        const jobs = await apiRequest<PublicJob[]>(`/api/v2/public/jobs/batch?ids=${idsParam}`, {
          signal: controller.signal
        });
        if (controller.signal.aborted || seq !== recRequestSeq.current) return;
        setRankedJobs(jobs);
      })
      .catch((failure) => {
        if (controller.signal.aborted || seq !== recRequestSeq.current) return;
        if (failure instanceof ApiClientError && failure.status === 401) {
          onLogout?.();
          return;
        }
        setRecResponse(null);
        setRankedJobs([]);
        setRecError(recommendationErrorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted && seq === recRequestSeq.current) {
          setLoadingRecommendations(false);
        }
      });

    return () => controller.abort();
  }, [
    selectedCv?.activeVersion?.cvVersionId,
    filterLocation,
    filterWorkMode,
    minScore,
    includeDegraded,
    excludedJobs,
    refreshCounter,
    session.accessToken,
    onLogout
  ]);

  function handleSelectCv(nextCvId: string) {
    setSelectedCvId(nextCvId);
    const params = new URLSearchParams(location.search);
    if (nextCvId) params.set("cv", nextCvId);
    else params.delete("cv");
    const qs = params.toString();
    navigate(`${routes.candidate.recommendations}${qs ? `?${qs}` : ""}`, { replace: true });
  }

  function resetFilters() {
    setFilterLocation("");
    setFilterWorkMode("");
    setMinScore(0);
    setHideApplied(false);
    setIncludeDegraded(false);
  }


  const hasActiveFilters = Boolean(filterLocation || filterWorkMode || minScore > 0 || hideApplied || includeDegraded);
  const hasCvSkillsUnavailable = Boolean(recResponse?.cvQualityFlags.includes("CV_SKILLS_UNAVAILABLE"));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Gợi ý việc làm từ CV"
        subtitle="Việc làm CNTT được sắp xếp theo mức độ phù hợp với CV của bạn."
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loadingCvs || loadingRecommendations}
            onClick={() => {
              void loadCvs();
              setRefreshCounter((value) => value + 1);
            }}
          >
            Làm mới gợi ý
          </Button>
        }
      />

      {applyBanner && <ErrorBanner tone="success" message={applyBanner} />}
      {historyUnavailable && (
        <ErrorBanner
          tone="error"
          message="Không tải được lịch sử ứng tuyển. Danh sách có thể gồm cả việc bạn đã ứng tuyển."
          action={<Button type="button" size="sm" variant="secondary" onClick={() => void loadApplications()}>Thử lại</Button>}
        />
      )}
      {cvError && (
        <ErrorBanner
          tone="error"
          message={cvError}
          action={
            <Button type="button" size="sm" variant="secondary" onClick={() => void loadCvs()}>
              Thử lại
            </Button>
          }
        />
      )}

      {loadingCvs ? (
        <div className="space-y-4" role="status" aria-label="Đang tải danh sách CV">
          <Skeleton className="h-24" />
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
        </div>
      ) : confirmedCvs.length === 0 ? (
        <EmptyState
          icon={<JobsIcon size={24} />}
          title={
            cvs.length === 0
              ? "Tải lên CV để nhận gợi ý việc làm phù hợp"
              : "CV của bạn chưa được xác nhận để gợi ý việc làm"
          }
          description={
            cvs.length === 0
              ? "Tải lên bản PDF rồi kiểm tra kỹ năng và kinh nghiệm được đọc từ CV."
              : processingCount > 0
                ? `Đang phân tích ${processingCount} CV. Khi có kết quả, hãy kiểm tra và xác nhận thông tin trong thư viện.`
                : `Có ${unconfirmedCount} CV chờ kiểm tra. Chọn một bản trong thư viện và xác nhận thông tin.`
          }
          action={
            <Button type="button" onClick={onOpenCvLibrary}>
              Đi tới CV của tôi
            </Button>
          }
        />
      ) : (
        <>
          <Card>
            <CardContent className="pt-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <label className="block flex-1 min-w-0 space-y-1.5 text-xs font-semibold text-ink-700">
                  <span>CV dùng để đối chiếu</span>
                  <select
                    aria-label="Chọn CV gợi ý việc làm"
                    value={selectedCv?.cvId ?? ""}
                    onChange={(event) => handleSelectCv(event.target.value)}
                    disabled={loadingRecommendations}
                    className={selectClass}
                  >
                    {confirmedCvs.map((cv) => (
                      <option key={cv.cvId} value={cv.cvId}>
                        {cv.title} ({cv.activeVersion.originalFilename})
                      </option>
                    ))}
                  </select>
                </label>

                {selectedCv && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setPreviewCvPage(undefined);
                      setPreviewCvOpen(true);
                    }}
                    className="shrink-0"
                  >
                    <EyeIcon size={15} aria-hidden="true" />
                    <span>Xem CV</span>
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-border-subtle">
                <label className="block space-y-1.5 text-xs font-semibold text-ink-700">
                  <span>Địa điểm</span>
                  <select
                    aria-label="Lọc gợi ý theo địa điểm"
                    value={filterLocation}
                    onChange={(event) => setFilterLocation(event.target.value)}
                    className={selectClass}
                  >
                    <option value="">Tất cả địa điểm</option>
                    {discovery.locations.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-ink-700">
                  <span>Chế độ làm việc</span>
                  <select
                    aria-label="Lọc gợi ý theo chế độ làm việc"
                    value={filterWorkMode}
                    onChange={(event) => setFilterWorkMode(event.target.value)}
                    className={selectClass}
                  >
                    <option value="">Tất cả chế độ</option>
                    <option value="ONSITE">Tại văn phòng</option>
                    <option value="HYBRID">Hybrid</option>
                    <option value="REMOTE">Từ xa</option>
                  </select>
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-ink-700">
                  <span>Mức độ phù hợp tối thiểu</span>
                  <select
                    aria-label="Mức độ phù hợp tối thiểu"
                    value={String(minScore)}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setMinScore(next);
                      if (next > 0) setIncludeDegraded(false);
                    }}
                    className={selectClass}
                  >
                    <option value="0">Tất cả mức phù hợp</option>
                    <option value="40">Từ 3 sao (≥ 40 điểm)</option>
                    <option value="60">Từ 4 sao (≥ 60 điểm)</option>
                    <option value="80">5 sao (≥ 80 điểm)</option>
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-ink-700">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                    <input
                      type="checkbox"
                      checked={hideApplied}
                      disabled={historyUnavailable}
                      onChange={(event) => setHideApplied(event.target.checked)}
                      className="h-4 w-4 accent-brand-600"
                    />
                    <span>Ẩn việc đã ứng tuyển</span>
                  </label>

                  <label
                    className={`inline-flex items-center gap-2 font-medium ${
                      minScore > 0 ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                    }`}
                    title={
                      minScore > 0
                        ? "Chỉ áp dụng khi chọn Tất cả mức phù hợp"
                        : "Hiển thị thêm các tin chưa nêu kỹ năng bắt buộc"
                    }
                  >
                    <input
                      type="checkbox"
                      checked={minScore === 0 && includeDegraded}
                      disabled={minScore > 0}
                      onChange={(event) => setIncludeDegraded(event.target.checked)}
                      className="h-4 w-4 accent-brand-600"
                    />
                    <span>Hiển thị kết quả tham khảo</span>
                  </label>
                </div>

                {hasActiveFilters && (
                  <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
                    Đặt lại bộ lọc
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {hasCvSkillsUnavailable && (
            <ErrorBanner
              tone="warning"
              message="CV đã chọn chưa có kỹ năng được xác minh có dẫn chứng. Hãy bổ sung kỹ năng và minh chứng trong CV để nhận gợi ý chính xác hơn."
              action={
                <Button type="button" size="sm" variant="secondary" onClick={onOpenCvLibrary}>
                  Cập nhật CV
                </Button>
              }
            />
          )}

          {recError && (
            <ErrorBanner
              tone="error"
              message={recError}
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setRefreshCounter((value) => value + 1)}
                >
                  Thử lại
                </Button>
              }
            />
          )}

          {recResponse && !loadingRecommendations && !recError && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-600">
              <span>
                Đã đối chiếu <strong className="text-ink-900">{recResponse.evaluatedJobsCount}</strong> tin CNTT đang mở ·
                hiển thị <strong className="text-ink-900">{visibleItems.length}</strong> gợi ý
                {recResponse.degradedCount > 0 && !includeDegraded && (
                  <> · đã ẩn {recResponse.degradedCount} tin thiếu kỹ năng bắt buộc</>
                )}
              </span>
              <span className="text-ink-500">
                Điểm phù hợp không dự đoán khả năng trúng tuyển.
              </span>
            </div>
          )}

          {loadingRecommendations ? (
            <div className="space-y-4" role="status" aria-label="Đang phân tích và xếp hạng việc làm phù hợp">
              <p className="text-sm text-ink-600 m-0">
                Đang đối chiếu CV với các vị trí đang tuyển…
              </p>
              <Skeleton className="h-48" />
              <Skeleton className="h-48" />
            </div>
          ) : !recError && visibleItems.length === 0 ? (
            <EmptyState
              icon={<JobsIcon size={24} />}
              title="Chưa tìm thấy việc làm phù hợp với bộ lọc hiện tại"
              description={
                hasCvSkillsUnavailable
                  ? "CV chưa có kỹ năng được xác minh. Hãy chỉnh sửa CV hoặc bật 'Hiển thị kết quả tham khảo'."
                  : "Thử đặt lại bộ lọc, giảm ngưỡng sao tối thiểu hoặc cập nhật thêm kỹ năng trong CV của bạn."
              }
              action={
                hasActiveFilters ? (
                  <Button type="button" variant="secondary" onClick={resetFilters}>
                    Đặt lại bộ lọc
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" onClick={() => navigate(routes.jobs)}>
                    Tìm tất cả việc làm
                  </Button>
                )
              }
            />
          ) : (
            <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-white">
              {visibleItems.map(({ recommendation, job }) => (
                <RecommendationJobCard
                  key={job.jobId}
                  recommendation={recommendation}
                  job={job}
                  existingApplication={applicationsByJobId[job.jobId] ?? null}
                  onOpenJob={onOpenJob}
                  onOpenCompany={onOpenCompany}
                  onApply={(targetJob) => setApplyJobId(targetJob.jobId)}
                  onViewApplication={(applicationId) =>
                    navigate(`${routes.candidate.applications}?application=${encodeURIComponent(applicationId)}`)
                  }
                  onPreviewCvPage={(page) => {
                    setPreviewCvPage(page);
                    setPreviewCvOpen(true);
                  }}
                />
              ))}
            </div>
          )}
        </>
      )}

      {previewCvOpen && selectedCv && (
        <CvPreviewModal
          open
          onClose={() => {
            setPreviewCvOpen(false);
            setPreviewCvPage(undefined);
          }}
          title={`Xem trước: ${selectedCv.title}`}
          filename={selectedCv.activeVersion.originalFilename}
          downloadPath={`/api/v2/cvs/${selectedCv.cvId}/file?cvVersionId=${encodeURIComponent(
            selectedCv.activeVersion.cvVersionId
          )}`}
          accessToken={session.accessToken}
          page={previewCvPage}
        />
      )}

      {applyJobId && selectedCv && (
        <CandidateJobsPanel
          key={`${applyJobId}:${selectedCv.cvId}:${selectedCv.activeVersion.cvVersionId}`}
          session={session}
          initialJobId={applyJobId}
          initialCvId={selectedCv.cvId}
          initialCvVersionId={selectedCv.activeVersion.cvVersionId}
          dialogOnly
          onOpenCvLibrary={() => {
            setApplyJobId(null);
            onOpenCvLibrary();
          }}
          onClose={() => setApplyJobId(null)}
          onApplied={(message) => {
            setApplyJobId(null);
            setApplyBanner(message);
            void loadApplications();
          }}
        />
      )}
    </div>
  );
}

/** Candidate CV-based IT job recommendations workspace wrapped with router fallback. */
export function CandidateRecommendationsPanel(props: Props) {
  return (
    <EnsureRouter>
      <CandidateRecommendationsPanelInner {...props} />
    </EnsureRouter>
  );
}
