import http from 'k6/http';
import { check } from 'k6';

const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i;

/**
 * Parse and validate runtime configuration from k6 __ENV.
 * Refuses non-loopback target URLs unless LOAD_ALLOW_REMOTE_QA=true.
 */
export function getConfig() {
  const rawBaseUrl = String(__ENV.LOAD_BASE_URL || 'http://127.0.0.1:8080').trim();
  const baseUrl = rawBaseUrl.replace(/\/+$/, '');
  const allowRemote = String(__ENV.LOAD_ALLOW_REMOTE_QA || '').toLowerCase() === 'true';

  const urlMatch = baseUrl.match(/^https?:\/\/([^/:?#]+|\[[^\]]+\])(?::\d+)?(?:\/.*)?$/i);
  if (!urlMatch) {
    throw new Error(`Invalid LOAD_BASE_URL "${baseUrl}". Expected http(s)://host[:port].`);
  }
  const host = urlMatch[1];
  if (!LOOPBACK_HOST_RE.test(host) && !allowRemote) {
    throw new Error(
      `Refusing non-loopback LOAD_BASE_URL="${baseUrl}" without LOAD_ALLOW_REMOTE_QA=true. ` +
        'Load tests must target an authorized isolated QA environment.'
    );
  }

  const profile = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
  if (profile !== 'smoke' && profile !== 'standard') {
    throw new Error(`Unsupported LOAD_PROFILE="${profile}". Expected "smoke" or "standard".`);
  }

  const thinkSecondsRaw = __ENV.LOAD_THINK_SECONDS;
  const thinkSeconds =
    thinkSecondsRaw !== undefined && thinkSecondsRaw !== ''
      ? Number(thinkSecondsRaw)
      : profile === 'smoke'
        ? 0.05
        : 0.3;

  return {
    baseUrl,
    allowRemote,
    profile,
    thinkSeconds: Number.isFinite(thinkSeconds) && thinkSeconds >= 0 ? thinkSeconds : 0.3,
    candidateEmail: __ENV.LOAD_CANDIDATE_EMAIL || '',
    candidatePassword: __ENV.LOAD_CANDIDATE_PASSWORD || '',
    candidateToken: __ENV.LOAD_CANDIDATE_TOKEN || '',
    cvVersionId: __ENV.LOAD_CV_VERSION_ID ? String(__ENV.LOAD_CV_VERSION_ID) : '',
    jobVersionId: __ENV.LOAD_JOB_VERSION_ID ? String(__ENV.LOAD_JOB_VERSION_ID) : '',
    summaryPath: String(__ENV.LOAD_SUMMARY_PATH || ''),
    pollIntervalMs: Math.max(50, Number(__ENV.LOAD_POLL_INTERVAL_MS || 300)),
    parseTimeoutMs: Math.max(1000, Number(__ENV.LOAD_PARSE_TIMEOUT_MS || 45000)),
    cleanupCvs: String(__ENV.LOAD_CLEANUP_CVS || 'true').toLowerCase() !== 'false',
  };
}

/**
 * Generate a valid RFC 4122 v4 UUID string for X-Correlation-Id and Idempotency-Key.
 */
export function randomUuid() {
  const bytes = [];
  for (let i = 0; i < 16; i += 1) {
    bytes.push(Math.floor(Math.random() * 256));
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Build standard request headers keeping correlation ID unique per request.
 */
export function apiHeaders(token, extra = {}) {
  const headers = {
    Accept: 'application/json',
    'X-Correlation-Id': randomUuid(),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  for (const [k, v] of Object.entries(extra)) {
    headers[k] = v;
  }
  return headers;
}

/**
 * Authenticate a QA candidate account via Gateway /api/v2/auth/login.
 */
export function login(baseUrl, email, password) {
  const res = http.post(
    `${baseUrl}/api/v2/auth/login`,
    JSON.stringify({
      email,
      password,
      clientType: 'WEB',
      deviceName: 'k6 Load Test',
    }),
    {
      headers: apiHeaders('', { 'Content-Type': 'application/json' }),
      tags: { endpoint: 'auth_login' },
    }
  );
  const ok = check(res, {
    'auth login status 200': (r) => r.status === 200,
    'auth login has accessToken': (r) => {
      try {
        const body = r.json();
        return Boolean(body && typeof body.accessToken === 'string' && body.accessToken.length > 0);
      } catch (_e) {
        return false;
      }
    },
  });
  if (!ok) {
    throw new Error(`QA login failed with HTTP ${res.status}`);
  }
  return String(res.json().accessToken);
}

/**
 * Safely parse JSON response body without throwing on empty/non-JSON bodies.
 */
export function safeJson(res) {
  try {
    return res.json();
  } catch (_e) {
    return null;
  }
}

/**
 * Discover public jobs, locations, categories, companies, and optional confirmed CV version ID.
 * Preserves all 64-bit BIGINT IDs as strings.
 */
export function discoverTargets(baseUrl, token, overrides = {}) {
  const jobsRes = http.get(`${baseUrl}/api/v2/public/jobs?page=0&size=50`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'setup_public_jobs' },
  });
  const jobsBody = jobsRes.status === 200 ? safeJson(jobsRes) : null;
  const rawJobs = jobsBody && Array.isArray(jobsBody.items) ? jobsBody.items : [];
  const jobs = rawJobs.map((j) => ({
    jobId: String(j.jobId),
    companyId: j.companyId !== undefined && j.companyId !== null ? String(j.companyId) : '',
    jobVersionId: j.jobVersionId !== undefined && j.jobVersionId !== null ? String(j.jobVersionId) : '',
    matchingSupported: Boolean(j.matchingSupported),
  }));

  const discRes = http.get(`${baseUrl}/api/v2/public/jobs/discovery`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'setup_discovery' },
  });
  const discBody = discRes.status === 200 ? safeJson(discRes) : null;
  const locations = discBody && Array.isArray(discBody.locations) ? discBody.locations.map(String) : [];
  const categories =
    discBody && Array.isArray(discBody.categories)
      ? discBody.categories.map((c) => ({
          industryId: c.industryId !== undefined && c.industryId !== null ? String(c.industryId) : '',
          specializationId:
            c.specializationId !== undefined && c.specializationId !== null ? String(c.specializationId) : '',
        }))
      : [];

  const compRes = http.get(`${baseUrl}/api/v2/public/companies`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'setup_companies' },
  });
  const compBody = compRes.status === 200 ? safeJson(compRes) : null;
  const rawCompanies = Array.isArray(compBody)
    ? compBody
    : compBody && Array.isArray(compBody.items)
      ? compBody.items
      : [];
  const companyIds = rawCompanies
    .map((c) => (c && c.companyId !== undefined && c.companyId !== null ? String(c.companyId) : ''))
    .filter(Boolean);

  let itJobVersionId = overrides.jobVersionId ? String(overrides.jobVersionId) : '';
  if (!itJobVersionId) {
    const itJob = jobs.find((j) => j.matchingSupported && j.jobVersionId);
    if (itJob) {
      itJobVersionId = itJob.jobVersionId;
    }
  }

  let cvVersionId = overrides.cvVersionId ? String(overrides.cvVersionId) : '';
  if (token && !cvVersionId) {
    const cvsRes = http.get(`${baseUrl}/api/v2/cvs`, {
      headers: apiHeaders(token),
      tags: { endpoint: 'setup_cvs' },
    });
    const cvsBody = cvsRes.status === 200 ? safeJson(cvsRes) : null;
    const rawCvs = Array.isArray(cvsBody)
      ? cvsBody
      : cvsBody && Array.isArray(cvsBody.items)
        ? cvsBody.items
        : [];
    const confirmed = rawCvs.find(
      (cv) => cv && cv.activeVersion && cv.activeVersion.processingStatus === 'CONFIRMED'
    );
    if (confirmed && confirmed.activeVersion && confirmed.activeVersion.cvVersionId) {
      cvVersionId = String(confirmed.activeVersion.cvVersionId);
    }
  }

  return {
    jobs,
    locations,
    categories,
    companyIds,
    itJobVersionId,
    cvVersionId,
  };
}

/**
 * Pick the numeric summary stats object cleanly from a k6 metric entry.
 */
function extractMetricValues(metric) {
  if (!metric || !metric.values) {
    return {};
  }
  const v = metric.values;
  const out = {};
  for (const key of ['count', 'rate', 'passes', 'fails', 'value', 'min', 'med', 'avg', 'p(90)', 'p(95)', 'p(99)', 'max']) {
    if (v[key] !== undefined && v[key] !== null) {
      out[key] = typeof v[key] === 'number' ? Number(v[key].toFixed(4)) : v[key];
    }
  }
  return out;
}

/**
 * Build structured JSON summary and concise stdout overview for handleSummary().
 */
export function buildStructuredSummary(scenarioName, profile, data, defaultPath, extraMeta = {}) {
  const summaryPath = String(__ENV.LOAD_SUMMARY_PATH || defaultPath);
  const metrics = data && data.metrics ? data.metrics : {};
  const extracted = {};
  for (const [name, metric] of Object.entries(metrics)) {
    extracted[name] = {
      type: metric.type,
      contains: metric.contains,
      values: extractMetricValues(metric),
      thresholds: metric.thresholds || undefined,
    };
  }

  const rootDurationMs =
    data && data.state && typeof data.state.testRunDurationMs === 'number'
      ? Number(data.state.testRunDurationMs.toFixed(2))
      : 0;

  const payload = {
    scenario: scenarioName,
    profile,
    generatedAt: new Date().toISOString(),
    testRunDurationMs: rootDurationMs,
    metrics: extracted,
    meta: extraMeta,
  };

  const httpReqs = extracted.http_reqs ? extracted.http_reqs.values : {};
  const httpFail = extracted.http_req_failed ? extracted.http_req_failed.values : {};
  const httpDur = extracted.http_req_duration ? extracted.http_req_duration.values : {};

  const lines = [
    `=== k6 Summary [${scenarioName} / ${profile}] ===`,
    `Duration: ${(rootDurationMs / 1000).toFixed(2)}s | Requests: ${httpReqs.count || 0} (${httpReqs.rate || 0} req/s) | Failed rate: ${httpFail.rate || 0}`,
    `HTTP latency (ms): avg=${httpDur.avg || 0}, p50=${httpDur.med || 0}, p95=${httpDur['p(95)'] || 0}, max=${httpDur.max || 0}`,
  ];

  const result = {
    stdout: `${lines.join('\n')}\n`,
  };
  result[summaryPath] = JSON.stringify(payload, null, 2);
  return result;
}
