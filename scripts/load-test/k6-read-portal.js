import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import {
  apiHeaders,
  buildStructuredSummary,
  discoverTargets,
  getConfig,
  login,
  safeJson,
} from './lib/common.js';

const epPublicDiscoveryMs = new Trend('ep_public_discovery_ms', true);
const epPublicJobsSearchMs = new Trend('ep_public_jobs_search_ms', true);
const epPublicJobDetailMs = new Trend('ep_public_job_detail_ms', true);
const epPublicCategoriesMs = new Trend('ep_public_categories_ms', true);
const epPublicCompaniesMs = new Trend('ep_public_companies_ms', true);
const epMatchingPreviewMs = new Trend('ep_matching_preview_ms', true);
const businessCheckPass = new Rate('business_check_pass');

const PROFILE = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
const PLAN = String(__ENV.LOAD_PLAN || PROFILE).toLowerCase();

function buildOptions(plan) {
  const thresholds = {
    http_req_failed: ['rate<0.01'],
    ep_public_jobs_search_ms: ['p(95)<1500'],
    ep_matching_preview_ms: ['p(95)<1000'],
  };
  if (plan === 'smoke') {
    return {
      vus: Number(__ENV.LOAD_SMOKE_VUS || 2),
      duration: String(__ENV.LOAD_SMOKE_DURATION || '5s'),
      thresholds,
    };
  }
  if (plan === 'portal-ramp') {
    return {
      stages: [
        { duration: String(__ENV.LOAD_RAMP1_UP || '20s'), target: Number(__ENV.LOAD_RAMP1_VUS || 20) },
        { duration: String(__ENV.LOAD_RAMP1_HOLD || '30s'), target: Number(__ENV.LOAD_RAMP1_VUS || 20) },
        { duration: String(__ENV.LOAD_RAMP2_UP || '20s'), target: Number(__ENV.LOAD_RAMP2_VUS || 50) },
        { duration: String(__ENV.LOAD_RAMP2_HOLD || '30s'), target: Number(__ENV.LOAD_RAMP2_VUS || 50) },
        { duration: String(__ENV.LOAD_RAMP3_UP || '20s'), target: Number(__ENV.LOAD_RAMP3_VUS || 100) },
        { duration: String(__ENV.LOAD_RAMP3_HOLD || '40s'), target: Number(__ENV.LOAD_RAMP3_VUS || 100) },
        { duration: String(__ENV.LOAD_RAMP4_UP || '20s'), target: Number(__ENV.LOAD_RAMP4_VUS || 150) },
        { duration: String(__ENV.LOAD_RAMP4_HOLD || '30s'), target: Number(__ENV.LOAD_RAMP4_VUS || 150) },
        { duration: String(__ENV.LOAD_COOLDOWN || '15s'), target: 0 },
      ],
      thresholds,
    };
  }
  return {
    stages: [
      { duration: String(__ENV.LOAD_STAGE1_RAMP || '20s'), target: Number(__ENV.LOAD_STAGE1_VUS || 10) },
      { duration: String(__ENV.LOAD_STAGE1_HOLD || '30s'), target: Number(__ENV.LOAD_STAGE1_VUS || 10) },
      { duration: String(__ENV.LOAD_STAGE2_RAMP || '20s'), target: Number(__ENV.LOAD_STAGE2_VUS || 30) },
      { duration: String(__ENV.LOAD_STAGE2_HOLD || '30s'), target: Number(__ENV.LOAD_STAGE2_VUS || 30) },
      { duration: String(__ENV.LOAD_STAGE3_RAMP || '20s'), target: Number(__ENV.LOAD_STAGE3_VUS || 50) },
      { duration: String(__ENV.LOAD_STAGE3_HOLD || '20s'), target: Number(__ENV.LOAD_STAGE3_VUS || 50) },
      { duration: String(__ENV.LOAD_COOLDOWN || '10s'), target: 0 },
    ],
    thresholds,
  };
}

export const options = buildOptions(PLAN);

export function setup() {
  const cfg = getConfig();
  let token = cfg.candidateToken;
  if (!token && cfg.candidateEmail && cfg.candidatePassword) {
    token = login(cfg.baseUrl, cfg.candidateEmail, cfg.candidatePassword);
  }
  const targets = discoverTargets(cfg.baseUrl, token, {
    cvVersionId: cfg.cvVersionId,
    jobVersionId: cfg.jobVersionId,
  });
  return {
    cfg,
    token,
    targets,
  };
}

export default function (ctx) {
  const { cfg, token, targets } = ctx;
  const baseUrl = cfg.baseUrl;

  // 1. Discovery metadata
  const discRes = http.get(`${baseUrl}/api/v2/public/jobs/discovery`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'public_discovery' },
  });
  epPublicDiscoveryMs.add(discRes.timings.duration);
  const discOk = check(discRes, {
    'discovery status 200': (r) => r.status === 200,
    'discovery has arrays': (r) => {
      const b = safeJson(r);
      return Boolean(b && Array.isArray(b.locations) && Array.isArray(b.categories));
    },
  });
  businessCheckPass.add(discOk);

  // 2. Paged job search (alternating unfiltered and filtered queries)
  let searchUrl = `${baseUrl}/api/v2/public/jobs?page=0&size=12`;
  if (__ITER % 2 === 1 && targets.locations.length > 0) {
    const loc = targets.locations[__ITER % targets.locations.length];
    searchUrl += `&location=${encodeURIComponent(loc)}`;
  } else if (__ITER % 3 === 2 && targets.categories.length > 0) {
    const cat = targets.categories[__ITER % targets.categories.length];
    if (cat.industryId) {
      searchUrl += `&industryId=${encodeURIComponent(cat.industryId)}`;
    }
  }
  const searchRes = http.get(searchUrl, {
    headers: apiHeaders(''),
    tags: { endpoint: 'public_jobs_search' },
  });
  epPublicJobsSearchMs.add(searchRes.timings.duration);
  const searchOk = check(searchRes, {
    'jobs search status 200': (r) => r.status === 200,
    'jobs search has items': (r) => {
      const b = safeJson(r);
      return Boolean(b && Array.isArray(b.items));
    },
  });
  businessCheckPass.add(searchOk);

  // 3. Single job detail lookup
  if (targets.jobs.length > 0) {
    const job = targets.jobs[(__VU + __ITER) % targets.jobs.length];
    const detailRes = http.get(
      `${baseUrl}/api/v2/public/jobs?page=0&size=1&jobId=${encodeURIComponent(job.jobId)}`,
      {
        headers: apiHeaders(''),
        tags: { endpoint: 'public_job_detail' },
      }
    );
    epPublicJobDetailMs.add(detailRes.timings.duration);
    const detailOk = check(detailRes, {
      'job detail status 200': (r) => r.status === 200,
    });
    businessCheckPass.add(detailOk);
  }

  // 4. Job category catalog
  const catRes = http.get(`${baseUrl}/api/v2/public/job-categories`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'public_categories' },
  });
  epPublicCategoriesMs.add(catRes.timings.duration);
  const catOk = check(catRes, {
    'job categories status 200': (r) => r.status === 200,
  });
  businessCheckPass.add(catOk);

  // 5. Public companies list & detail
  const compListRes = http.get(`${baseUrl}/api/v2/public/companies`, {
    headers: apiHeaders(''),
    tags: { endpoint: 'public_companies' },
  });
  epPublicCompaniesMs.add(compListRes.timings.duration);
  const compListOk = check(compListRes, {
    'companies list status 200': (r) => r.status === 200,
  });
  businessCheckPass.add(compListOk);

  if (targets.companyIds.length > 0) {
    const companyId = targets.companyIds[(__VU + __ITER) % targets.companyIds.length];
    const compDetailRes = http.get(
      `${baseUrl}/api/v2/public/companies/${encodeURIComponent(companyId)}`,
      {
        headers: apiHeaders(''),
        tags: { endpoint: 'public_companies' },
      }
    );
    epPublicCompaniesMs.add(compDetailRes.timings.duration);
    const compDetailOk = check(compDetailRes, {
      'company detail status 200': (r) => r.status === 200,
    });
    businessCheckPass.add(compDetailOk);
  }

  // 6. Optional authenticated pre-apply matching preview (NFR-003)
  if (token && targets.cvVersionId && targets.itJobVersionId) {
    const previewRes = http.post(
      `${baseUrl}/api/v2/matching-requests/preview`,
      JSON.stringify({
        cvVersionId: String(targets.cvVersionId),
        jobVersionId: String(targets.itJobVersionId),
      }),
      {
        headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
        tags: { endpoint: 'matching_preview' },
      }
    );
    epMatchingPreviewMs.add(previewRes.timings.duration);
    const previewOk = check(previewRes, {
      'matching preview status 200': (r) => r.status === 200,
      'matching preview has finalScore': (r) => {
        const b = safeJson(r);
        return Boolean(b && typeof b.finalScore === 'number');
      },
    });
    businessCheckPass.add(previewOk);
  }

  if (cfg.thinkSeconds > 0) {
    sleep(cfg.thinkSeconds);
  }
}

export function handleSummary(data) {
  const scenarioName = PLAN === 'portal-ramp' ? 'portal-ramp' : 'read-portal';
  return buildStructuredSummary(scenarioName, PLAN, data, 'summary-read.json', {
    plan: PLAN,
    previewEnabled: Boolean(__ENV.LOAD_CANDIDATE_TOKEN || __ENV.LOAD_CANDIDATE_EMAIL || __ENV.LOAD_CV_VERSION_ID),
  });
}
