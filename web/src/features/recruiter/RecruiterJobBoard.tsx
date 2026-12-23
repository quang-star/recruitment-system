import { FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiClientError, apiRequest } from "../../shared/api/client";
import { usePagedResource } from "../../shared/api/pagination";
import { AuthSession } from "../../shared/auth/session";
import { externalAiPolicyVersion } from "../../shared/components/ExternalAiConsent";
import {
  BanknoteIcon,
  BarChartIcon,
  CheckCircleIcon,
  CompanyIcon,
  MapPinIcon,
  PencilIcon,
  UsersIcon
} from "../../shared/components/Icon";
import { RichTextContent, richTextToPlainText } from "../../shared/components/richText";
import { EnsureRouter, routes } from "../../shared/router";
import { ConfirmDialog } from "../../shared/components/ConfirmDialog";
import { useUnsavedChanges } from "../../shared/useUnsavedChanges";
import { Badge, Button, Card, EmptyState, ErrorBanner, cn } from "../../shared/ui";
import { formatJobLocation, workModeLabel } from "../public/jobPresentation";
import { CategoryFilterValue, emptyCategoryFilter } from "./JobCategoryFilter";
import { itIndustryId } from "./JobCategoryFields";
import { RecruiterApplicationsPanel } from "./RecruiterApplicationsPanel";
import { RecruiterJdReview } from "./RecruiterJdReview";
import { RecruiterJobAnalytics } from "./RecruiterJobAnalytics";
import { RecruiterJobEditor } from "./RecruiterJobEditor";
import { RecruiterJobList } from "./RecruiterJobList";
import {
  emptyJob,
  formatJobSalary,
  getJobErrorMessage,
  JdSkill,
  Job,
  JobForm,
  jobStatusLabel,
  jobStatusTone,
  ParsedJd,
  toForm,
  WorkspaceTab
} from "./recruiterJobTypes";

type BoardCompanyOption = {
  companyId: string;
  displayName: string;
  status?: "PENDING" | "ACTIVE" | "SUSPENDED" | "CLOSED";
};

const validWorkspaceTabs: readonly WorkspaceTab[] = ["editor", "review", "preview", "pipeline", "analytics"];
const validStatusFilters = ["DRAFT", "PUBLISHED", "CLOSED"] as const;

function parseWorkspaceTab(search: string): WorkspaceTab | null {
  const tab = new URLSearchParams(search).get("tab");
  return tab && validWorkspaceTabs.includes(tab as WorkspaceTab) ? (tab as WorkspaceTab) : null;
}

function parseStatusFilter(search: string): string {
  const param = new URLSearchParams(search).get("status");
  return param && (validStatusFilters as readonly string[]).includes(param) ? param : "ALL";
}

type RecruiterJobBoardProps = {
  session: AuthSession;
  companyId: string | null;
  companyName?: string | null;
  companies?: BoardCompanyOption[];
  onSelectCompany?: (companyId: string) => void;
  onCreateCompany?: () => void;
  canRecruit: boolean;
  companyStatus?: "PENDING" | "ACTIVE" | "SUSPENDED" | "CLOSED";
  initialJobId?: string | null;
  initialNewJob?: boolean;
};

function RecruiterJobBoardContent({
  session,
  companyId,
  companyName = null,
  companies = [],
  onSelectCompany,
  onCreateCompany,
  canRecruit,
  companyStatus = "PENDING",
  initialJobId,
  initialNewJob = false
}: RecruiterJobBoardProps) {
  const location = useLocation();
  const rawNavigate = useNavigate();
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  const routeIsNewJob = initialNewJob || normalizedPath === routes.recruiter.newJob;
  const routeTab = parseWorkspaceTab(location.search);

  const [selectedRecord, setSelectedRecord] = useState<Job | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(initialJobId ?? null);
  const [draftCompanyId, setDraftCompanyId] = useState<string | null>(companyId);
  const [form, setForm] = useState<JobForm>(emptyJob);
  const [saving, setSaving] = useState(false);
  const [syncingConfirm, setSyncingConfirm] = useState(false);
  const [parsedJd, setParsedJd] = useState<ParsedJd | null>(null);
  const [parsedJdDraft, setParsedJdDraft] = useState<ParsedJd["payload"] | null>(null);
  const [loadingParsedJd, setLoadingParsedJd] = useState(false);
  const [parsedJdTimedOut, setParsedJdTimedOut] = useState(false);
  const [parsedJdRefreshTick, setParsedJdRefreshTick] = useState(0);
  const accessTokenRef = useRef(session.accessToken);
  accessTokenRef.current = session.accessToken;
  const syncCancelRef = useRef<(() => void) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closingJob, setClosingJob] = useState<Job | null>(null);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);

  const [viewMode, setViewMode] = useState<"list" | "workspace">(
    initialJobId || routeIsNewJob ? "workspace" : "list"
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(
    routeTab ?? (initialJobId ? "pipeline" : "editor")
  );
  const [jobSearch, setJobSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>(() => parseStatusFilter(location.search));
  const [sort, setSort] = useState("newest");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterValue>(emptyCategoryFilter);
  const [companyCounts, setCompanyCounts] = useState<{
    jobs?: number;
    publishedJobs?: number;
    draftJobs?: number;
    closedJobs?: number;
  } | null>(null);
  const [countsTick, setCountsTick] = useState(0);
  const [jobApplicationCounts, setJobApplicationCounts] = useState<Record<string, number>>({});

  const results = usePagedResource<Job>(
    companyId ? `/api/v2/companies/${companyId}/jobs` : null,
    { q: jobSearch, status: statusFilter === "ALL" ? "" : statusFilter, sort, ...categoryFilter },
    session.accessToken
  );
  const jobs = results.items;

  useEffect(() => {
    const nonDraftIds = jobs.filter((job) => job.status !== "DRAFT").map((job) => job.jobId);
    if (nonDraftIds.length === 0) return;
    let active = true;
    void Promise.all(
      nonDraftIds.map(async (id) => {
        try {
          const res = await apiRequest<{ total?: number }>(
            `/api/v2/recruiter/applications?jobId=${encodeURIComponent(id)}&page=0&size=1`,
            { accessToken: accessTokenRef.current }
          );
          return typeof res?.total === "number" ? ([id, res.total] as const) : null;
        } catch {
          return null;
        }
      })
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, number> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      if (Object.keys(next).length > 0) {
        setJobApplicationCounts((prev) => ({ ...prev, ...next }));
      }
    });
    return () => {
      active = false;
    };
  }, [jobs, session.accessToken, countsTick]);

  useEffect(() => {
    if (!companyId) {
      setCompanyCounts(null);
      return;
    }
    let active = true;
    void apiRequest<{ metrics?: Record<string, number> }>(`/api/v2/dashboard?companyId=${companyId}`, {
      accessToken: accessTokenRef.current
    })
      .then((res) => {
        if (active && res?.metrics) setCompanyCounts(res.metrics);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [companyId, session.userId, countsTick]);
  const handledInitialJobRef = useRef<string | null>(null);
  const skipCompanyResetRef = useRef(false);
  const prevCompanyIdRef = useRef<string | null>(companyId);
  const normalizedPathRef = useRef(normalizedPath);
  normalizedPathRef.current = normalizedPath;
  const prevLocationRef = useRef({ pathname: normalizedPath, search: location.search });

  useEffect(() => {
    setDraftCompanyId(companyId);
    const prevCompanyId = prevCompanyIdRef.current;
    const companyChanged = prevCompanyId !== companyId;
    prevCompanyIdRef.current = companyId;
    if (!companyChanged) return;
    if (skipCompanyResetRef.current) {
      skipCompanyResetRef.current = false;
      return;
    }
    const preservingUnhandledDeepLink = Boolean(
      initialJobId && handledInitialJobRef.current !== `${prevCompanyId}:${initialJobId}`
    );
    if (preservingUnhandledDeepLink) return;
    setSelectedJobId(null);
    setSelectedRecord(null);
    setForm(emptyJob);
    setActiveTab("editor");
    setViewMode("list");
    handledInitialJobRef.current = null;
    if (
      normalizedPathRef.current !== routes.recruiter.jobs &&
      normalizedPathRef.current.startsWith(routes.recruiter.jobs)
    ) {
      rawNavigate(routes.recruiter.jobs, { replace: true });
    }
  }, [companyId, initialJobId, rawNavigate]);

  useEffect(() => {
    const nextStatus = parseStatusFilter(location.search);
    setStatusFilter((current) => (current === nextStatus ? current : nextStatus));
  }, [location.search]);

  useEffect(() => {
    const prev = prevLocationRef.current;
    if (prev.pathname === normalizedPath && prev.search === location.search) return;
    prevLocationRef.current = { pathname: normalizedPath, search: location.search };

    if (normalizedPath === routes.recruiter.jobs) {
      setViewMode("list");
      setSelectedJobId(null);
      setSelectedRecord(null);
      setForm(emptyJob);
      setMessage(null);
      setError(null);
      return;
    }
    if (normalizedPath === routes.recruiter.newJob) {
      if (viewMode !== "workspace" || selectedJobId !== null) {
        setSelectedJobId(null);
        setSelectedRecord(null);
        setForm(emptyJob);
        setActiveTab("editor");
        setViewMode("workspace");
        setMessage(null);
        setError(null);
      }
      return;
    }
    if (normalizedPath.startsWith(`${routes.recruiter.jobs}/`) && routeTab && routeTab !== activeTab) {
      setActiveTab(routeTab);
    }
  }, [activeTab, location.search, normalizedPath, routeTab, selectedJobId, viewMode]);

  useEffect(() => {
    if (!initialJobId || !companyId) return;
    const key = `${companyId}:${initialJobId}`;
    if (handledInitialJobRef.current === key) return;
    const target = jobs.find((j) => j.jobId === initialJobId);
    if (target) {
      handledInitialJobRef.current = key;
      setSelectedJobId(target.jobId);
      setSelectedRecord(target);
      setForm(toForm(target));
      setActiveTab(routeTab ?? (target.status === "DRAFT" ? "editor" : "pipeline"));
      setViewMode("workspace");
      return;
    }
    let active = true;
    void apiRequest<Job>(`/api/v2/jobs/${encodeURIComponent(initialJobId)}`, {
      accessToken: accessTokenRef.current
    })
      .then((fetched) => {
        if (!active) return;
        if (fetched.companyId !== companyId) {
          if (onSelectCompany) {
            skipCompanyResetRef.current = true;
            handledInitialJobRef.current = `${fetched.companyId}:${initialJobId}`;
            onSelectCompany(fetched.companyId);
          } else {
            return;
          }
        } else {
          handledInitialJobRef.current = key;
        }
        setSelectedJobId(fetched.jobId);
        setSelectedRecord(fetched);
        setForm(toForm(fetched));
        setActiveTab(routeTab ?? (fetched.status === "DRAFT" ? "editor" : "pipeline"));
        setViewMode("workspace");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [initialJobId, jobs, companyId, session.userId, onSelectCompany, routeTab]);

  const selectedJobVersionId = selectedRecord?.jobVersionId ?? null;
  const selectedMatchingSupported = selectedRecord?.matchingSupported;
  const selectedJdFailed = selectedRecord?.jdProcessingStatus === "FAILED";

  useEffect(() => {
    return () => {
      syncCancelRef.current?.();
      syncCancelRef.current = null;
    };
  }, [selectedJobId, selectedJobVersionId]);

  useEffect(() => {
    let active = true;
    if (!selectedJobVersionId || selectedMatchingSupported === false) {
      setParsedJd(null);
      setParsedJdDraft(null);
      setParsedJdTimedOut(false);
      setLoadingParsedJd(false);
      return () => {
        active = false;
      };
    }
    if (selectedJdFailed) {
      setParsedJd(null);
      setParsedJdDraft(null);
      setParsedJdTimedOut(false);
      setLoadingParsedJd(false);
      return () => {
        active = false;
      };
    }
    setLoadingParsedJd(true);
    setParsedJdTimedOut(false);
    void (async () => {
      for (let attempt = 0; attempt < 12 && active; attempt += 1) {
        try {
          const result = await apiRequest<ParsedJd>(`/api/v2/parsed-jds/${selectedJobVersionId}`, {
            accessToken: accessTokenRef.current
          });
          if (active) {
            setParsedJd(result);
            setParsedJdDraft(structuredClone(result.payload));
            setParsedJdTimedOut(false);
          }
          return;
        } catch (requestError) {
          const pending = requestError instanceof ApiClientError && requestError.status === 404;
          if (!pending) {
            if (active) {
              setParsedJdTimedOut(true);
              setError(getJobErrorMessage(requestError));
            }
            return;
          }
          if (attempt < 11) await new Promise((resolve) => window.setTimeout(resolve, 1000));
        }
      }
      if (active) {
        setParsedJd(null);
        setParsedJdDraft(null);
        setParsedJdTimedOut(true);
      }
    })().finally(() => {
      if (active) setLoadingParsedJd(false);
    });
    return () => {
      active = false;
    };
  }, [selectedJobVersionId, selectedMatchingSupported, selectedJdFailed, session.userId, parsedJdRefreshTick]);

  const reviewDirty =
    !!parsedJd && !!parsedJdDraft && JSON.stringify(parsedJdDraft) !== JSON.stringify(parsedJd.payload);
  const lockedNonDraftSelected = selectedRecord?.status === "PUBLISHED" || selectedRecord?.status === "CLOSED";
  const formDirty = lockedNonDraftSelected
    ? false
    : JSON.stringify(form) !== JSON.stringify(selectedRecord ? toForm(selectedRecord) : emptyJob);

  useUnsavedChanges(reviewDirty || formDirty, (attempt = 1) => {
    const remaining = Math.max(1, 3 - attempt);
    setError(
      `Bạn còn thay đổi chưa lưu. Hãy lưu trước khi chuyển màn hình (bấm thêm ${remaining} lần nữa để bỏ thay đổi).`
    );
  });

  function requestLeave(action: () => void) {
    if (saving) {
      setError("Đang lưu dữ liệu, vui lòng chờ hoàn tất.");
      return;
    }
    if (reviewDirty || formDirty) {
      setPendingLeaveAction(() => action);
      return;
    }
    action();
  }

  function selectWorkspaceTab(tab: WorkspaceTab) {
    setActiveTab(tab);
    if (selectedJobId) {
      rawNavigate(`${routes.recruiter.jobDetail(selectedJobId)}?tab=${tab}`, { replace: true });
    }
  }

  function selectJob(job: Job, targetTab?: WorkspaceTab) {
    const resolvedTab = targetTab ?? (job.status === "DRAFT" ? "editor" : "pipeline");
    requestLeave(() => {
      if (companyId) {
        handledInitialJobRef.current = `${companyId}:${job.jobId}`;
      }
      setSelectedJobId(job.jobId);
      setSelectedRecord(job);
      setForm(toForm(job));
      setActiveTab(resolvedTab);
      setViewMode("workspace");
      setMessage(null);
      setError(null);
      rawNavigate(`${routes.recruiter.jobDetail(job.jobId)}?tab=${resolvedTab}`);
    });
  }

  function newJob() {
    requestLeave(() => {
      setSelectedJobId(null);
      setSelectedRecord(null);
      setForm(emptyJob);
      setActiveTab("editor");
      setViewMode("workspace");
      setMessage(null);
      setError(null);
      rawNavigate(routes.recruiter.newJob);
    });
  }

  function duplicateJob(job: Job) {
    requestLeave(() => {
      if (companyId && initialJobId) {
        handledInitialJobRef.current = `${companyId}:${initialJobId}`;
      }
      const base = toForm(job);
      const deadlineMs = job.applicationDeadline ? Date.parse(job.applicationDeadline) : NaN;
      const isExpiredDeadline = Number.isFinite(deadlineMs) && deadlineMs < Date.now();
      setSelectedJobId(null);
      setSelectedRecord(null);
      setForm({
        ...base,
        title: `${base.title} (Bản sao)`.slice(0, 200),
        applicationDeadline: isExpiredDeadline ? "" : base.applicationDeadline
      });
      setActiveTab("editor");
      setViewMode("workspace");
      setParsedJd(null);
      setParsedJdDraft(null);
      setMessage("Đã tạo bản sao vào biểu mẫu. Kiểm tra nội dung rồi lưu bản nháp.");
      setError(null);
      rawNavigate(routes.recruiter.newJob);
    });
  }

  function backToList() {
    requestLeave(() => {
      setViewMode("list");
      setSelectedJobId(null);
      setSelectedRecord(null);
      setForm(emptyJob);
      setMessage(null);
      setError(null);
      rawNavigate(routes.recruiter.jobs);
    });
  }

  function updateForm<K extends keyof JobForm>(key: K, value: JobForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function syncConfirmedProjection(
    jobId: string,
    jobVersionId: string,
    initialStatus?: Job["jdProcessingStatus"]
  ) {
    syncCancelRef.current?.();
    if (!jobId || initialStatus === undefined || initialStatus === "CONFIRMED" || initialStatus === "NOT_REQUIRED") {
      setSyncingConfirm(false);
      return;
    }
    let cancelled = false;
    syncCancelRef.current = () => {
      cancelled = true;
      setSyncingConfirm(false);
    };
    setSyncingConfirm(true);
    try {
      for (let attempt = 0; attempt < 16 && !cancelled; attempt += 1) {
        try {
          const refreshed = await apiRequest<Job>(`/api/v2/jobs/${encodeURIComponent(jobId)}`, {
            accessToken: accessTokenRef.current
          });
          if (cancelled || refreshed.jobVersionId !== jobVersionId) return;
          if (refreshed.jdProcessingStatus === "CONFIRMED" || refreshed.jdProcessingStatus === undefined) {
            setSelectedRecord(refreshed);
            results.refresh();
            return;
          }
        } catch {
          return;
        }
        if (attempt < 15) {
          await new Promise((resolve) => window.setTimeout(resolve, 500));
        }
      }
    } finally {
      if (!cancelled) {
        setSyncingConfirm(false);
      }
    }
  }

  async function saveDraft(mode: "continue" | "stay" | "publish") {
    if (!companyId || saving) return;
    if (!form.title.trim()) {
      setError("Vui lòng nhập Tiêu đề tin tuyển dụng.");
      return;
    }
    if (!richTextToPlainText(form.description).trim()) {
      setError("Vui lòng nhập Mô tả công việc.");
      return;
    }
    if (!richTextToPlainText(form.requirementsText).trim()) {
      setError("Vui lòng nhập Yêu cầu ứng viên.");
      return;
    }
    if (form.salaryMin && form.salaryMax && Number(form.salaryMin) > Number(form.salaryMax)) {
      setError("Lương tối thiểu không được lớn hơn lương tối đa.");
      return;
    }
    setSaving(true);
    setMessage(null);
    setError(null);
    const payload = {
      ...form,
      category: { ...form.category, positionName: form.category.positionName.trim() || null },
      benefitsText: form.benefitsText || null,
      locationText: form.locationText || null,
      province: form.province.trim() || null,
      externalAiPolicyVersion: form.externalAiConsent ? externalAiPolicyVersion : null,
      countryCode: form.countryCode || null,
      workMode: form.workMode || null,
      employmentType: form.employmentType || null,
      seniorityLevel: form.seniorityLevel || null,
      salaryMin: form.salaryNegotiable ? null : (form.salaryMin ? Number(form.salaryMin) : null),
      salaryMax: form.salaryNegotiable ? null : (form.salaryMax ? Number(form.salaryMax) : null),
      salaryCurrency: form.salaryNegotiable ? null : (form.salaryMin || form.salaryMax ? form.salaryCurrency : null),
      salaryPeriod: form.salaryNegotiable ? null : (form.salaryMin || form.salaryMax ? form.salaryPeriod : null),
      applicationDeadline: form.applicationDeadline ? new Date(form.applicationDeadline).toISOString() : null,
      ...(selectedJobId ? { version: selectedRecord?.version } : {})
    };
    const targetCompanyId = selectedJobId ? companyId : (draftCompanyId ?? companyId);
    if (!targetCompanyId) {
      setSaving(false);
      return;
    }
    const prevJobVersionId = selectedRecord?.jobVersionId ?? null;
    try {
      const saved = await apiRequest<Job>(
        selectedJobId ? `/api/v2/jobs/${selectedJobId}` : `/api/v2/companies/${targetCompanyId}/jobs`,
        {
          method: selectedJobId ? "PUT" : "POST",
          accessToken: session.accessToken,
          body: JSON.stringify(payload)
        }
      );
      if (!selectedJobId && targetCompanyId !== companyId && onSelectCompany) {
        skipCompanyResetRef.current = true;
        onSelectCompany(targetCompanyId);
      }
      if (!selectedJobId && companyId) {
        handledInitialJobRef.current = `${targetCompanyId}:${saved.jobId}`;
      }
      const sameVersionKept = Boolean(prevJobVersionId && saved.jobVersionId === prevJobVersionId);
      setSelectedRecord(saved);
      results.refresh();
      setCountsTick((v) => v + 1);
      setSelectedJobId(saved.jobId);
      setForm(toForm(saved));
      setViewMode("workspace");
      if (!sameVersionKept) {
        setParsedJd(null);
        setParsedJdDraft(null);
      }

      if (mode === "publish") {
        if (saved.applicationDeadline && Date.parse(saved.applicationDeadline) <= Date.now()) {
          setActiveTab("preview");
          rawNavigate(`${routes.recruiter.jobDetail(saved.jobId)}?tab=preview`, { replace: !selectedJobId });
          setError("Hạn nhận hồ sơ đã qua. Hãy cập nhật hạn mới trước khi đăng tin.");
          return;
        }
        if (saved.matchingSupported === false && canPublish) {
          try {
            const published = await apiRequest<Job>(`/api/v2/jobs/${saved.jobId}/publish?version=${saved.version}`, {
              method: "POST",
              accessToken: session.accessToken
            });
            setSelectedRecord(published);
            setForm(toForm(published));
            results.refresh();
            setCountsTick((v) => v + 1);
            setActiveTab("pipeline");
            rawNavigate(`${routes.recruiter.jobDetail(published.jobId)}?tab=pipeline`, { replace: !selectedJobId });
            setMessage("Tin tuyển dụng đã được đăng công khai.");
            return;
          } catch (publishError) {
            setActiveTab("preview");
            rawNavigate(`${routes.recruiter.jobDetail(saved.jobId)}?tab=preview`, { replace: !selectedJobId });
            setError(getJobErrorMessage(publishError));
            return;
          }
        }
        setActiveTab("preview");
        rawNavigate(`${routes.recruiter.jobDetail(saved.jobId)}?tab=preview`, { replace: !selectedJobId });
        setMessage("Đã lưu bản nháp.");
        return;
      }

      if (mode === "continue") {
        let nextTab: WorkspaceTab = "review";
        let successMessage = "Đã lưu bản nháp. Hệ thống đang phân tích tiêu chí tuyển dụng…";
        if (saved.matchingSupported === false) {
          nextTab = "preview";
          successMessage = "Đã lưu tin. Ngành này chưa hỗ trợ AI; kiểm tra lại thông tin rồi bấm Đăng tin.";
        } else if (sameVersionKept && (saved.jdProcessingStatus === "CONFIRMED" || parsedJd?.status === "CONFIRMED")) {
          nextTab = "preview";
          successMessage = "Đã cập nhật thông tin tin tuyển dụng. Tiêu chí AI đã xác nhận vẫn được giữ nguyên.";
        }
        setActiveTab(nextTab);
        rawNavigate(`${routes.recruiter.jobDetail(saved.jobId)}?tab=${nextTab}`, { replace: !selectedJobId });
        setMessage(successMessage);
        return;
      }

      setActiveTab("editor");
      if (!selectedJobId) {
        rawNavigate(`${routes.recruiter.jobDetail(saved.jobId)}?tab=editor`, { replace: true });
      }
      setMessage(
        saved.matchingSupported === false
          ? "Đã lưu tin. Ngành này chưa hỗ trợ AI; có thể đăng tin và tuyển dụng thủ công."
          : "Đã lưu bản nháp."
      );
    } catch (requestError) {
      setError(getJobErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveDraft("continue");
  }

  async function changeState(job: Job, action: "publish" | "close") {
    setMessage(null);
    setError(null);
    if (action === "publish" && companyStatus !== "ACTIVE") {
      setError("Công ty cần được Admin duyệt hoạt động trước khi đăng tin.");
      return;
    }
    if (saving || formDirty || reviewDirty) {
      setError("Hãy lưu các thay đổi trước khi đăng hoặc đóng tin.");
      return;
    }
    setSaving(true);
    try {
      if (action === "publish") {
        if (job.applicationDeadline && Date.parse(job.applicationDeadline) <= Date.now()) {
          setError("Hạn nhận hồ sơ đã qua. Hãy cập nhật hạn mới trước khi đăng tin.");
          return;
        }
        if (job.matchingSupported !== false) {
          const cachedConfirmed = parsedJd?.jobVersionId === job.jobVersionId && parsedJd.status === "CONFIRMED";
          if (!cachedConfirmed) {
            let currentParsedJd: ParsedJd;
            try {
              currentParsedJd = await apiRequest<ParsedJd>(`/api/v2/parsed-jds/${job.jobVersionId}`, {
                accessToken: session.accessToken
              });
            } catch (parsedError) {
              if (parsedError instanceof ApiClientError && parsedError.status === 404) {
                setError("Hệ thống đang phân tích tiêu chí tuyển dụng. Hãy mở bước 'Xác nhận tiêu chí AI' và xác nhận trước khi đăng tin.");
                return;
              }
              throw parsedError;
            }
            if (currentParsedJd.status !== "CONFIRMED") {
              setError("Cần kiểm tra và xác nhận tiêu chí tuyển dụng trước khi đăng tin.");
              return;
            }
          }
        }
        let currentVersion = job.version;
        let updated: Job | null = null;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            updated = await apiRequest<Job>(`/api/v2/jobs/${job.jobId}/publish?version=${currentVersion}`, {
              method: "POST",
              accessToken: session.accessToken
            });
            break;
          } catch (publishErr) {
            const canRetrySync =
              publishErr instanceof ApiClientError &&
              (publishErr.status === 400 || publishErr.status === 409) &&
              /Parsed JD must be confirmed/i.test(publishErr.error.message) &&
              attempt < 3;
            if (!canRetrySync) {
              throw publishErr;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 600));
            try {
              const latest = await apiRequest<Job>(`/api/v2/jobs/${encodeURIComponent(job.jobId)}`, {
                accessToken: session.accessToken
              });
              currentVersion = latest.version;
            } catch {
              // Keep current version if refresh lookup fails.
            }
          }
        }
        if (!updated) return;
        results.refresh();
        setCountsTick((v) => v + 1);
        if (selectedJobId === updated.jobId) {
          setSelectedRecord(updated);
          setForm(toForm(updated));
          setActiveTab("pipeline");
          rawNavigate(`${routes.recruiter.jobDetail(updated.jobId)}?tab=pipeline`, { replace: true });
        }
        setMessage("Tin tuyển dụng đã được đăng công khai.");
        return;
      }

      const updated = await apiRequest<Job>(`/api/v2/jobs/${job.jobId}/close?version=${job.version}`, {
        method: "POST",
        accessToken: session.accessToken
      });
      results.refresh();
      setCountsTick((v) => v + 1);
      if (selectedJobId === updated.jobId) {
        setSelectedRecord(updated);
        setForm(toForm(updated));
      }
      setMessage("Tin tuyển dụng đã được đóng.");
    } catch (requestError) {
      setError(getJobErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function saveAndConfirmParsedJd() {
    if (!parsedJd || saving) return;
    if (reviewDirty && parsedJdDraft) {
      const allSkills = [...parsedJdDraft.requirements.requiredSkills, ...parsedJdDraft.requirements.preferredSkills];
      if (allSkills.some((skill) => !skill.raw.trim())) {
        setError("Tên kỹ năng không được để trống.");
        return;
      }
    }
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      let revisionIdToConfirm = parsedJd.revisionId;
      if (reviewDirty && parsedJdDraft) {
        const updated = await apiRequest<ParsedJd>(`/api/v2/parsed-jds/${parsedJd.jobVersionId}`, {
          method: "PATCH",
          accessToken: session.accessToken,
          body: JSON.stringify({ expectedRevisionId: parsedJd.revisionId, payload: parsedJdDraft })
        });
        revisionIdToConfirm = updated.revisionId;
      }
      const confirmed = await apiRequest<ParsedJd>(`/api/v2/parsed-jds/${parsedJd.jobVersionId}/confirm`, {
        method: "POST",
        accessToken: session.accessToken,
        body: JSON.stringify({ expectedRevisionId: revisionIdToConfirm })
      });
      setParsedJd(confirmed);
      setParsedJdDraft(structuredClone(confirmed.payload));
      if (selectedRecord?.status === "DRAFT") {
        setActiveTab("preview");
        if (selectedJobId) {
          rawNavigate(`${routes.recruiter.jobDetail(selectedJobId)}?tab=preview`, { replace: true });
        }
        setMessage("Đã xác nhận tiêu chí tuyển dụng. Kiểm tra bản xem trước rồi bấm Đăng tin.");
      } else {
        setMessage("Đã xác nhận tiêu chí tuyển dụng.");
      }
      void syncConfirmedProjection(
        confirmed.jobId || selectedJobId || "",
        confirmed.jobVersionId,
        selectedRecord?.jdProcessingStatus
      );
    } catch (requestError) {
      setError(getJobErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function saveParsedJd() {
    if (!parsedJd || !parsedJdDraft || saving) return;
    const allSkills = [...parsedJdDraft.requirements.requiredSkills, ...parsedJdDraft.requirements.preferredSkills];
    if (allSkills.some((skill) => !skill.raw.trim())) {
      setError("Tên kỹ năng không được để trống.");
      return;
    }
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await apiRequest<ParsedJd>(`/api/v2/parsed-jds/${parsedJd.jobVersionId}`, {
        method: "PATCH",
        accessToken: session.accessToken,
        body: JSON.stringify({ expectedRevisionId: parsedJd.revisionId, payload: parsedJdDraft })
      });
      setParsedJd(updated);
      setParsedJdDraft(structuredClone(updated.payload));
      setMessage("Đã lưu thay đổi tiêu chí. Kiểm tra lại rồi bấm xác nhận.");
    } catch (requestError) {
      setError(getJobErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  function updateJdSkill(section: "requiredSkills" | "preferredSkills", index: number, raw: string) {
    if (!parsedJdDraft) return;
    setParsedJdDraft({
      ...parsedJdDraft,
      requirements: {
        ...parsedJdDraft.requirements,
        [section]: parsedJdDraft.requirements[section].map((skill, itemIndex) =>
          itemIndex === index ? { ...skill, raw } : skill
        )
      }
    });
  }

  function addJdSkill(section: "requiredSkills" | "preferredSkills") {
    if (!parsedJdDraft) return;
    const skill: JdSkill = {
      raw: "",
      canonicalSkillId: null,
      normalizationStatus: "UNRESOLVED",
      criticality: section === "requiredSkills" ? "CRITICAL" : "NORMAL",
      minimumMonths: null,
      evidenceIds: [],
      confidence: 1,
      confirmedByRecruiter: true
    };
    setParsedJdDraft({
      ...parsedJdDraft,
      requirements: {
        ...parsedJdDraft.requirements,
        [section]: [...parsedJdDraft.requirements[section], skill]
      }
    });
  }

  function removeJdSkill(section: "requiredSkills" | "preferredSkills", index: number) {
    if (!parsedJdDraft) return;
    setParsedJdDraft({
      ...parsedJdDraft,
      requirements: {
        ...parsedJdDraft.requirements,
        [section]: parsedJdDraft.requirements[section].filter((_, itemIndex) => itemIndex !== index)
      }
    });
  }

  function handleStatusFilterChange(nextStatus: string) {
    setStatusFilter(nextStatus);
    const params = new URLSearchParams(location.search);
    if (nextStatus === "ALL" || !(validStatusFilters as readonly string[]).includes(nextStatus)) {
      params.delete("status");
    } else {
      params.set("status", nextStatus);
    }
    const nextSearch = params.toString();
    rawNavigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
  }

  if (!companyId) {
    return (
      <EmptyState
        icon={<CompanyIcon size={28} />}
        title="Chưa có hồ sơ công ty"
        description="Tạo hoặc chọn một hồ sơ công ty để bắt đầu đăng và quản lý tin tuyển dụng."
        action={
          onCreateCompany ? (
            <Button type="button" variant="primary" size="sm" onClick={onCreateCompany}>
              Tạo hồ sơ công ty
            </Button>
          ) : undefined
        }
      />
    );
  }

  const selectedJob = selectedRecord;
  const canPublish = canRecruit && companyStatus === "ACTIVE";
  const salaryLabel = selectedJob ? formatJobSalary(selectedJob) : null;
  const isDraftWorkspace = !selectedJob || selectedJob.status === "DRAFT";
  const isItFlow = selectedJob ? selectedJob.matchingSupported !== false : form.category.industryId === itIndustryId;
  const isDraftCriteriaConfirmed =
    !isItFlow || parsedJd?.status === "CONFIRMED" || selectedJob?.jdProcessingStatus === "CONFIRMED";
  const stepperSteps: Array<{ id: WorkspaceTab; num: number; label: string; enabled: boolean }> = isItFlow
    ? [
        { id: "editor", num: 1, label: "Thông tin & Mô tả", enabled: true },
        { id: "review", num: 2, label: "Xác nhận tiêu chí AI", enabled: Boolean(selectedRecord) },
        { id: "preview", num: 3, label: "Xem trước & Đăng tin", enabled: Boolean(selectedRecord) }
      ]
    : [
        { id: "editor", num: 1, label: "Thông tin & Mô tả", enabled: true },
        { id: "preview", num: 2, label: "Xem trước & Đăng tin", enabled: Boolean(selectedRecord) }
      ];

  return (
    <div className="space-y-6">
      {companyStatus !== "ACTIVE" && <ErrorBanner tone="info" message={companyStatus === "PENDING"
        ? "Công ty đang chờ Admin duyệt. Bạn có thể chuẩn bị bản nháp; chỉ công ty đang hoạt động được đăng tin. Tải lại trang sau khi được duyệt."
        : "Công ty hiện chưa hoạt động nên không thể đăng tin tuyển dụng."} />}
      {viewMode === "list" && (
        <RecruiterJobList
          jobs={jobs}
          paging={results}
          companyCounts={companyCounts}
          applicationCounts={jobApplicationCounts}
          canRecruit={canRecruit}
          canPublish={canPublish}
          jobSearch={jobSearch}
          onJobSearchChange={setJobSearch}
          statusFilter={statusFilter}
          onStatusFilterChange={handleStatusFilterChange}
          sort={sort}
          onSortChange={setSort}
          categoryFilter={categoryFilter}
          onCategoryFilterChange={setCategoryFilter}
          message={message}
          error={error}
          onNewJob={newJob}
          onSelectJob={selectJob}
          onChangeState={(job, action) => {
            if (action === "close") setClosingJob(job);
            else void changeState(job, action);
          }}
        />
      )}

      {/* Preserve drafts without exposing offscreen fields to keyboard or screen reader users. */}
      <div
        inert={viewMode === "list"}
        className={cn(
          viewMode === "list"
            ? "fixed -left-[10000px] top-0 h-px w-px overflow-hidden opacity-0 pointer-events-none"
            : "space-y-5"
        )}
      >
        <nav aria-label="Đường dẫn tin tuyển dụng" className="flex items-center gap-2 text-xs text-ink-500">
          <button
            type="button"
            onClick={backToList}
            className="font-medium text-ink-700 hover:text-brand-700 hover:underline cursor-pointer bg-transparent border-0 p-0"
          >
            Danh sách tin tuyển dụng
          </button>
          <span aria-hidden="true">/</span>
          <span className="font-semibold text-ink-900">
            {selectedRecord ? selectedRecord.title : "Tạo tin tuyển dụng mới"}
          </span>
        </nav>

        <div className="space-y-5">
          {selectedJobId && activeTab !== "editor" && activeTab !== "review" && (
            <>
              {message && <ErrorBanner tone="success" message={message} />}
              {error && <ErrorBanner tone="error" message={error} />}
            </>
          )}

          {selectedJob && isDraftWorkspace && activeTab !== "preview" && (
            <header className="rounded-lg border border-border-subtle bg-white px-6 py-4 shadow-card space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="warning">Bản nháp</Badge>
                {selectedJob.matchingSupported === false && (
                  <Badge tone="info">Sàng lọc thủ công (Ngoài CNTT)</Badge>
                )}
                <span className="text-xs font-medium text-ink-500 tabular-nums-kpi">
                  v{selectedJob.jobVersionNumber}
                </span>
              </div>
              <h3 className="text-lg font-bold text-ink-900 m-0">{selectedJob.title}</h3>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-600">
                <span className="inline-flex items-center gap-1.5">
                  <MapPinIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                  <span>{formatJobLocation(selectedJob, "full")}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CompanyIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                  <span>{workModeLabel(selectedJob.workMode)}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <UsersIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                  <span>{selectedJob.openings} chỉ tiêu</span>
                </span>
                {salaryLabel && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                    <BanknoteIcon size={14} className="text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>{salaryLabel}</span>
                  </span>
                )}
              </div>
            </header>
          )}

          {selectedJob && !isDraftWorkspace && (
            <header className="rounded-lg border border-border-subtle bg-white px-6 py-5 shadow-card space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={jobStatusTone(selectedJob.status)}>{jobStatusLabel(selectedJob.status)}</Badge>
                    {selectedJob.matchingSupported === false && (
                      <Badge tone="info">Sàng lọc thủ công (Ngoài CNTT)</Badge>
                    )}
                    <span className="text-xs font-medium text-ink-500 tabular-nums-kpi">
                      v{selectedJob.jobVersionNumber}
                    </span>
                  </div>
                  <h3 className="text-xl font-bold text-ink-900 m-0">{selectedJob.title}</h3>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-600">
                    <span className="inline-flex items-center gap-1.5">
                      <MapPinIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                      <span>{formatJobLocation(selectedJob, "full")}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <CompanyIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                      <span>{workModeLabel(selectedJob.workMode)}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <UsersIcon size={14} className="text-ink-400 shrink-0" aria-hidden="true" />
                      <span>{selectedJob.openings} chỉ tiêu</span>
                    </span>
                    {salaryLabel && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                        <BanknoteIcon size={14} className="text-emerald-600 shrink-0" aria-hidden="true" />
                        <span>{salaryLabel}</span>
                      </span>
                    )}
                  </div>
                </div>

                {canRecruit && selectedJob.status === "PUBLISHED" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="danger" size="sm" disabled={saving} onClick={() => setClosingJob(selectedJob)}>
                      Đóng tin
                    </Button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5 border-t border-border-subtle pt-3">
                {[
                  { id: "pipeline" as const, label: "Hồ sơ ứng tuyển", Icon: UsersIcon },
                  { id: "analytics" as const, label: "Thống kê tin này", Icon: BarChartIcon },
                  { id: "editor" as const, label: "Chi tiết tin tuyển dụng", Icon: PencilIcon }
                ].map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => requestLeave(() => selectWorkspaceTab(id))}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer",
                      activeTab === id
                        ? "bg-brand-50 text-brand-700"
                        : "text-ink-600 hover:bg-slate-100 hover:text-ink-900"
                    )}
                  >
                    <Icon size={14} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
                {selectedRecord?.matchingSupported !== false && (
                  <button
                    type="button"
                    onClick={() =>
                      requestLeave(() => {
                        selectWorkspaceTab("review");
                        setError(null);
                      })
                    }
                    className={cn(
                      "rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer",
                      activeTab === "review"
                        ? "bg-brand-50 text-brand-700"
                        : "text-ink-600 hover:bg-slate-100 hover:text-ink-900"
                    )}
                  >
                    Tiêu chí đã xác nhận
                  </button>
                )}
              </div>
            </header>
          )}

          {isDraftWorkspace && (
            <nav
              aria-label="Tiến trình tạo và đăng tin"
              className="flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-white px-4 py-3"
            >
              {stepperSteps.map((step) => {
                const active = activeTab === step.id || (!selectedJobId && step.id === "editor");
                const completed =
                  step.enabled &&
                  ((step.id === "editor" && Boolean(selectedRecord)) ||
                    (step.id === "review" && isDraftCriteriaConfirmed));
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={!step.enabled}
                    onClick={() => {
                      if (!step.enabled) return;
                      if (step.id !== "editor" && formDirty) {
                        setError("Hãy lưu tin tuyển dụng trước khi chuyển sang bước tiếp theo.");
                        return;
                      }
                      if (step.id === activeTab) return;
                      requestLeave(() => {
                        setError(null);
                        selectWorkspaceTab(step.id);
                      });
                    }}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors",
                      active
                        ? "border-brand-600 bg-brand-50 text-brand-800"
                        : step.enabled
                          ? "border-border-subtle bg-white text-ink-700 hover:bg-slate-50 cursor-pointer"
                          : "border-border-subtle bg-slate-50 text-ink-400 cursor-not-allowed"
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold",
                        active
                          ? "bg-brand-600 text-white"
                          : completed
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-200 text-ink-700"
                      )}
                    >
                      {completed && !active ? "✓" : step.num}
                    </span>
                    <span>{step.label}</span>
                  </button>
                );
              })}
            </nav>
          )}

          {selectedJobId && activeTab === "pipeline" && (
            <RecruiterApplicationsPanel
              key={selectedJobId}
              session={session}
              jobId={selectedJobId}
              canTransition={canRecruit}
            />
          )}

          {selectedJobId && activeTab === "analytics" && (
            <RecruiterJobAnalytics
              jobId={selectedJobId}
              jobTitle={selectedJob?.title ?? "Tin tuyển dụng"}
              openings={selectedJob?.openings ?? 1}
              accessToken={session.accessToken}
              onOpenPipeline={() => setActiveTab("pipeline")}
            />
          )}

          {selectedRecord && activeTab === "review" && (
            <RecruiterJdReview
              selectedRecord={selectedRecord}
              parsedJd={parsedJd}
              parsedJdDraft={parsedJdDraft}
              loadingParsedJd={loadingParsedJd}
              parsedJdTimedOut={parsedJdTimedOut}
              reviewDirty={reviewDirty}
              saving={saving}
              message={message}
              error={error}
              canRecruit={canRecruit}
              onAddSkill={addJdSkill}
              onUpdateSkill={updateJdSkill}
              onRemoveSkill={removeJdSkill}
              onUpdateExperienceMonths={(months) => {
                if (!parsedJdDraft) return;
                setParsedJdDraft({
                  ...parsedJdDraft,
                  requirements: {
                    ...parsedJdDraft.requirements,
                    minimumRelevantExperienceMonths: months
                  }
                });
              }}
              onSaveParsedJd={() => void saveParsedJd()}
              onSaveAndConfirmParsedJd={() => void saveAndConfirmParsedJd()}
              onBackToEditor={() => requestLeave(() => selectWorkspaceTab("editor"))}
              onContinueToPreview={() => requestLeave(() => selectWorkspaceTab("preview"))}
              onRetryParsedJd={() => setParsedJdRefreshTick((v) => v + 1)}
            />
          )}

          {selectedRecord && activeTab === "preview" && (() => {
            const isIt = selectedRecord.matchingSupported !== false;
            const isConfirmed = !isIt || parsedJd?.status === "CONFIRMED" || selectedRecord.jdProcessingStatus === "CONFIRMED";
            const isExpired = Boolean(
              selectedRecord.applicationDeadline && Date.parse(selectedRecord.applicationDeadline) <= Date.now()
            );
            const requiredSkills = parsedJd?.payload.requirements.requiredSkills ?? [];
            const preferredSkills = parsedJd?.payload.requirements.preferredSkills ?? [];
            const minExpMonths = parsedJd?.payload.requirements.minimumRelevantExperienceMonths ?? null;

            return (
              <Card padding="lg" className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border-subtle pb-4">
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-ink-600 m-0">
                      Xem trước góc nhìn ứng viên
                    </p>
                    <h3 className="text-xl font-bold text-ink-900 m-0">{selectedRecord.title}</h3>
                    <p className="text-xs text-ink-500 m-0">
                      {formatJobLocation(selectedRecord, "full")} · {workModeLabel(selectedRecord.workMode)} ·{" "}
                      {salaryLabel || "Thỏa thuận"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone={canPublish ? "success" : "warning"}>
                      {canPublish ? "Công ty đã duyệt" : "Công ty đang chờ duyệt"}
                    </Badge>
                    {!isIt ? (
                      <Badge tone="info">Ngoài CNTT · Xét thủ công</Badge>
                    ) : syncingConfirm ? (
                      <Badge tone="warning">Đang đồng bộ xác nhận…</Badge>
                    ) : (
                      <Badge tone={isConfirmed ? "success" : "warning"}>
                        {isConfirmed ? "Tiêu chí AI đã xác nhận" : "Chưa xác nhận tiêu chí AI"}
                      </Badge>
                    )}
                  </div>
                </div>

                {isExpired && (
                  <ErrorBanner
                    tone="error"
                    message="Hạn nhận hồ sơ đã qua. Hãy cập nhật hạn mới trước khi đăng tin."
                    action={
                      <Button type="button" variant="secondary" size="sm" onClick={() => selectWorkspaceTab("editor")}>
                        Cập nhật hạn nhận hồ sơ
                      </Button>
                    }
                  />
                )}

                {isIt && !isConfirmed && (
                  <ErrorBanner
                    tone="info"
                    message="Cần xác nhận tiêu chí tuyển dụng AI ở bước 2 trước khi đăng tin công khai."
                    action={
                      <Button type="button" variant="secondary" size="sm" onClick={() => selectWorkspaceTab("review")}>
                        Đi tới bước xác nhận tiêu chí
                      </Button>
                    }
                  />
                )}

                {isIt && parsedJd?.status === "CONFIRMED" && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
                      <CheckCircleIcon size={15} className="text-emerald-700 shrink-0" aria-hidden="true" />
                      <span>Tóm tắt tiêu chí AI đã xác nhận</span>
                    </div>
                    <div className="text-xs text-ink-700 space-y-1">
                      <p className="m-0">
                        <strong>Kỹ năng bắt buộc:</strong>{" "}
                        {requiredSkills.length > 0 ? requiredSkills.map((s) => s.raw).join(", ") : "Không yêu cầu cụ thể"}
                      </p>
                      {preferredSkills.length > 0 && (
                        <p className="m-0">
                          <strong>Kỹ năng ưu tiên:</strong> {preferredSkills.map((s) => s.raw).join(", ")}
                        </p>
                      )}
                      {minExpMonths !== null && (
                        <p className="m-0">
                          <strong>Kinh nghiệm tối thiểu:</strong> {minExpMonths} tháng
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-4">
                  <div className="space-y-1">
                    <h4 className="text-sm font-semibold text-ink-900 m-0">Mô tả công việc</h4>
                    <RichTextContent content={selectedRecord.description} className="text-ink-800" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="text-sm font-semibold text-ink-900 m-0">Yêu cầu ứng viên</h4>
                    <RichTextContent content={selectedRecord.requirementsText} className="text-ink-800" />
                  </div>
                  {selectedRecord.benefitsText && (
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold text-ink-900 m-0">Quyền lợi</h4>
                      <RichTextContent content={selectedRecord.benefitsText} className="text-ink-800" />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => selectWorkspaceTab(isIt ? "review" : "editor")}
                  >
                    ← Quay lại bước trước
                  </Button>
                  {canRecruit && selectedRecord.status === "DRAFT" && (
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={!canPublish || saving || syncingConfirm || isExpired || !isConfirmed}
                      loading={saving || syncingConfirm}
                      onClick={() => void changeState(selectedRecord, "publish")}
                    >
                      {syncingConfirm ? "Đang đồng bộ…" : "Đăng tin tuyển dụng"}
                    </Button>
                  )}
                </div>
              </Card>
            );
          })()}

          {(!selectedJobId || activeTab === "editor") && (
            <RecruiterJobEditor
              form={form}
              selectedJob={selectedJob}
              selectedJobId={selectedJobId}
              companyId={selectedJobId ? companyId : (draftCompanyId ?? companyId)}
              companyName={
                companies.find((c) => c.companyId === (selectedJobId ? companyId : (draftCompanyId ?? companyId)))
                  ?.displayName ?? companyName
              }
              companies={companies}
              onSelectDraftCompany={(nextId) => setDraftCompanyId(nextId)}
              session={session}
              canRecruit={canRecruit}
              canPublish={canPublish}
              saving={saving}
              formDirty={formDirty}
              isItCategory={isItFlow}
              alreadyConfirmed={isDraftCriteriaConfirmed}
              message={message}
              error={error}
              onUpdateForm={updateForm}
              onSubmit={save}
              onSaveOnly={() => void saveDraft("stay")}
              onAdvanceStep={() =>
                selectWorkspaceTab(isItFlow ? (isDraftCriteriaConfirmed ? "preview" : "review") : "preview")
              }
              onSaveAndPublish={() => void saveDraft("publish")}
              onChangeState={(job, action) => {
                if (action === "close") setClosingJob(job);
                else void changeState(job, action);
              }}
              onDuplicate={duplicateJob}
              onSuggestionApplied={(value) => {
                updateForm("category", value);
                setError(null);
                setMessage("Đã áp dụng gợi ý vào biểu mẫu. Lưu bản nháp để ghi nhận thay đổi.");
              }}
            />
          )}

          {!canRecruit && (
            <ErrorBanner
              tone="info"
              message="Bạn có quyền xem JD và pipeline, nhưng không thể sửa hoặc chuyển trạng thái."
            />
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingLeaveAction)}
        title="Rời khỏi biểu mẫu chưa lưu?"
        description="Bạn có thay đổi chưa được lưu. Nếu rời khỏi màn hình này, các thay đổi hiện tại sẽ bị mất."
        confirmLabel="Bỏ thay đổi"
        cancelLabel="Ở lại chỉnh sửa"
        busy={saving}
        onCancel={() => setPendingLeaveAction(null)}
        onConfirm={() => {
          const action = pendingLeaveAction;
          setPendingLeaveAction(null);
          setError(null);
          action?.();
        }}
      />

      <ConfirmDialog
        open={Boolean(closingJob)}
        title="Đóng tin tuyển dụng"
        description={
          closingJob
            ? `Bạn chắc chắn muốn đóng tin "${closingJob.title}"? Tin đã đóng sẽ ngừng tiếp nhận hồ sơ mới và không thể mở lại.`
            : ""
        }
        confirmLabel={saving ? "Đang đóng…" : "Xác nhận đóng tin"}
        busy={saving}
        onCancel={() => {
          if (!saving) setClosingJob(null);
        }}
        onConfirm={() => {
          if (!closingJob) return;
          const target = closingJob;
          setClosingJob(null);
          void changeState(target, "close");
        }}
      />
    </div>
  );
}

export function RecruiterJobBoard(props: RecruiterJobBoardProps) {
  return (
    <EnsureRouter>
      <RecruiterJobBoardContent {...props} />
    </EnsureRouter>
  );
}
