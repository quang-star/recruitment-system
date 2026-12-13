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

const FIXTURES_DIR = String(__ENV.LOAD_FIXTURES_DIR || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
const FALLBACK_PDF = open('./fixtures/synthetic-cv.pdf', 'b');

const HEAVY_POOL = FIXTURES_DIR
  ? [
      { tier: '2mb', bytes: open(`${FIXTURES_DIR}/cv-heavy-text-2mb.pdf`, 'b') },
      { tier: '5mb', bytes: open(`${FIXTURES_DIR}/cv-heavy-text-5mb.pdf`, 'b') },
      { tier: 'ocr', bytes: open(`${FIXTURES_DIR}/cv-scan-ocr-2page.pdf`, 'b') },
    ]
  : [{ tier: 'light', bytes: FALLBACK_PDF }];

const isolationPortalReadMs = new Trend('isolation_portal_read_ms', true);
const isolationPortalFail = new Rate('isolation_portal_fail');
const isolationAiUploadMs = new Trend('isolation_ai_upload_ms', true);
const isolationAiParseMs = new Trend('isolation_ai_parse_ms', true);
const isolationAiSuccess = new Rate('isolation_ai_success');

const PROFILE = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
const PLAN = String(__ENV.LOAD_PLAN || (PROFILE === 'smoke' ? 'smoke' : 'mixed-isolation')).toLowerCase();

const STORM_START_S = PLAN === 'smoke' ? 1 : PLAN === 'soak-stability' ? 10 : 20;
const STORM_END_S = PLAN === 'smoke' ? 3 : PLAN === 'soak-stability' ? 610 : 110;

function buildScenarios(plan) {
  if (plan === 'smoke') {
    return {
      portal_readers: {
        executor: 'constant-vus',
        exec: 'runPortalReader',
        vus: Number(__ENV.LOAD_SMOKE_VUS || 2),
        duration: String(__ENV.LOAD_SMOKE_DURATION || '4s'),
      },
      heavy_ai_storm: {
        executor: 'per-vu-iterations',
        exec: 'runHeavyAiStorm',
        startTime: '1s',
        vus: 1,
        iterations: 1,
        maxDuration: '30s',
      },
    };
  }
  if (plan === 'soak-stability') {
    const soakDur = String(__ENV.LOAD_SOAK_DURATION || '10m');
    return {
      portal_readers: {
        executor: 'constant-vus',
        exec: 'runPortalReader',
        vus: Number(__ENV.LOAD_SOAK_READ_VUS || 30),
        duration: soakDur,
      },
      heavy_ai_storm: {
        executor: 'constant-vus',
        exec: 'runHeavyAiStorm',
        startTime: '10s',
        vus: Number(__ENV.LOAD_SOAK_UPLOAD_VUS || 5),
        duration: soakDur,
      },
    };
  }
  const readVus = Number(__ENV.LOAD_ISOLATION_READ_VUS || 50);
  const uploadVus = Number(__ENV.LOAD_ISOLATION_UPLOAD_VUS || 15);
  return {
    portal_readers: {
      executor: 'ramping-vus',
      exec: 'runPortalReader',
      startVUs: 0,
      stages: [
        { duration: '10s', target: readVus },
        { duration: '110s', target: readVus },
        { duration: '10s', target: 0 },
      ],
    },
    heavy_ai_storm: {
      executor: 'ramping-vus',
      exec: 'runHeavyAiStorm',
      startTime: '20s',
      startVUs: 0,
      stages: [
        { duration: '15s', target: uploadVus },
        { duration: '60s', target: uploadVus },
        { duration: '15s', target: 0 },
      ],
      gracefulRampDown: '15s',
    },
  };
}

export const options = {
  scenarios: buildScenarios(PLAN),
  thresholds: {
    isolation_portal_fail: ['rate<0.01'],
    isolation_portal_read_ms: ['p(95)<1500'],
    isolation_ai_upload_ms: ['p(95)<2500'],
    isolation_ai_success: ['rate>0.98'],
  },
};

export function setup() {
  const cfg = getConfig();
  let token = cfg.candidateToken;
  if (!token && cfg.candidateEmail && cfg.candidatePassword) {
    token = login(cfg.baseUrl, cfg.candidateEmail, cfg.candidatePassword);
  }
  if (!token) {
    throw new Error(
      'Mixed isolation test requires LOAD_CANDIDATE_TOKEN or LOAD_CANDIDATE_EMAIL + LOAD_CANDIDATE_PASSWORD.'
    );
  }
  const targets = discoverTargets(cfg.baseUrl, token, {
    cvVersionId: cfg.cvVersionId,
    jobVersionId: cfg.jobVersionId,
  });
  return { cfg, token, targets };
}

export function runPortalReader(ctx) {
  const { cfg, targets } = ctx;
  const baseUrl = cfg.baseUrl;

  const r1 = http.get(`${baseUrl}/api/v2/public/jobs/discovery`, {
    headers: apiHeaders(''),
    tags: { workload: 'portal_read', endpoint: 'public_discovery' },
  });
  isolationPortalReadMs.add(r1.timings.duration);
  isolationPortalFail.add(r1.status !== 200);

  const r2 = http.get(`${baseUrl}/api/v2/public/jobs?page=0&size=12`, {
    headers: apiHeaders(''),
    tags: { workload: 'portal_read', endpoint: 'public_jobs_search' },
  });
  isolationPortalReadMs.add(r2.timings.duration);
  isolationPortalFail.add(r2.status !== 200);

  if (targets.jobs.length > 0) {
    const job = targets.jobs[(__VU + __ITER) % targets.jobs.length];
    const r3 = http.get(
      `${baseUrl}/api/v2/public/jobs?page=0&size=1&jobId=${encodeURIComponent(job.jobId)}`,
      {
        headers: apiHeaders(''),
        tags: { workload: 'portal_read', endpoint: 'public_job_detail' },
      }
    );
    isolationPortalReadMs.add(r3.timings.duration);
    isolationPortalFail.add(r3.status !== 200);
  }

  const r4 = http.get(`${baseUrl}/api/v2/public/companies`, {
    headers: apiHeaders(''),
    tags: { workload: 'portal_read', endpoint: 'public_companies' },
  });
  isolationPortalReadMs.add(r4.timings.duration);
  isolationPortalFail.add(r4.status !== 200);

  sleep(cfg.thinkSeconds > 0 ? cfg.thinkSeconds : 0.1);
}

export function runHeavyAiStorm(ctx) {
  const { cfg, token, targets } = ctx;
  const baseUrl = cfg.baseUrl;
  const pollSec = cfg.pollIntervalMs / 1000;
  const effectiveTimeoutMs = Math.max(cfg.parseTimeoutMs, 120000);
  const fixture = HEAVY_POOL[(__VU + __ITER) % HEAVY_POOL.length];

  const tStart = Date.now();
  const upRes = http.post(
    `${baseUrl}/api/v2/cvs`,
    {
      title: `k6 Isolation [${fixture.tier}] VU${__VU} I${__ITER}`,
      externalAiConsent: 'false',
      file: http.file(fixture.bytes, `k6-iso-${fixture.tier}.pdf`, 'application/pdf'),
    },
    {
      headers: apiHeaders(token),
      tags: { workload: 'heavy_ai', endpoint: 'cv_upload', pdf_tier: fixture.tier },
      timeout: '60s',
    }
  );
  isolationAiUploadMs.add(upRes.timings.duration);

  const upBody = safeJson(upRes);
  const cvId = upBody && upBody.cvId !== undefined ? String(upBody.cvId) : '';
  const cvVersionId =
    upBody && upBody.activeVersion && upBody.activeVersion.cvVersionId !== undefined
      ? String(upBody.activeVersion.cvVersionId)
      : '';

  const uploaded = check(upRes, {
    'isolation upload accepted': (r) => r.status === 200 || r.status === 201,
    'isolation has cvVersionId': () => Boolean(cvId && cvVersionId),
  });
  if (!uploaded) {
    isolationAiSuccess.add(false);
    return;
  }

  let revisionId = '';
  const deadline = Date.now() + effectiveTimeoutMs;
  while (Date.now() < deadline) {
    const pollRes = http.get(`${baseUrl}/api/v2/parsed-cvs/${encodeURIComponent(cvVersionId)}`, {
      headers: apiHeaders(token),
      tags: { workload: 'heavy_ai', endpoint: 'parsed_cv_poll' },
      responseCallback: http.expectedStatuses(200, 404, 409),
    });
    if (pollRes.status === 200) {
      const parsedBody = safeJson(pollRes);
      if (parsedBody && parsedBody.revisionId !== undefined && parsedBody.revisionId !== null) {
        revisionId = String(parsedBody.revisionId);
        break;
      }
    }
    sleep(pollSec);
  }

  if (!revisionId) {
    isolationAiSuccess.add(false);
    cleanupCv(baseUrl, token, cvId, cfg.cleanupCvs);
    return;
  }

  isolationAiParseMs.add(Date.now() - tStart);
  isolationAiSuccess.add(true);

  if (targets.itJobVersionId) {
    const confirmRes = http.post(
      `${baseUrl}/api/v2/parsed-cvs/${encodeURIComponent(cvVersionId)}/confirm`,
      JSON.stringify({ expectedRevisionId: revisionId }),
      {
        headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
        tags: { workload: 'heavy_ai', endpoint: 'parsed_cv_confirm' },
      }
    );
    if (confirmRes.status === 200) {
      http.post(
        `${baseUrl}/api/v2/matching-requests/preview`,
        JSON.stringify({ cvVersionId, jobVersionId: targets.itJobVersionId }),
        {
          headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
          tags: { workload: 'heavy_ai', endpoint: 'matching_preview' },
        }
      );
    }
  }

  cleanupCv(baseUrl, token, cvId, cfg.cleanupCvs);
}

function cleanupCv(baseUrl, token, cvId, shouldCleanup) {
  if (!shouldCleanup || !cvId) {
    return;
  }
  const curRes = http.get(`${baseUrl}/api/v2/cvs/${encodeURIComponent(cvId)}`, {
    headers: apiHeaders(token),
    tags: { workload: 'heavy_ai', endpoint: 'cv_get_for_delete' },
    responseCallback: http.expectedStatuses(200, 404),
  });
  if (curRes.status !== 200) {
    return;
  }
  const curBody = safeJson(curRes);
  if (curBody && curBody.version !== undefined && curBody.version !== null) {
    http.del(
      `${baseUrl}/api/v2/cvs/${encodeURIComponent(cvId)}?version=${encodeURIComponent(String(curBody.version))}`,
      null,
      {
        headers: apiHeaders(token),
        tags: { workload: 'heavy_ai', endpoint: 'cv_delete_cleanup' },
        responseCallback: http.expectedStatuses(200, 204, 404, 409),
      }
    );
  }
}

export function handleSummary(data) {
  return buildStructuredSummary(PLAN, PROFILE, data, 'summary-mixed.json', {
    plan: PLAN,
    stormStartSeconds: STORM_START_S,
    stormEndSeconds: STORM_END_S,
    fixturesDir: FIXTURES_DIR || 'built-in-fallback',
  });
}
