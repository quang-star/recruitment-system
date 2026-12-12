import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  apiHeaders,
  buildStructuredSummary,
  discoverTargets,
  getConfig,
  login,
  safeJson,
} from './lib/common.js';

const svcCorePublicMs = new Trend('svc_core_public_ms', true);
const svcCoreAuthMs = new Trend('svc_core_auth_ms', true);
const svcAuthServiceMs = new Trend('svc_auth_service_ms', true);
const svcAuthLoginMs = new Trend('svc_auth_login_ms', true);
const svcAiPreviewMs = new Trend('svc_ai_preview_ms', true);
const rpsCheckPass = new Rate('rps_check_pass');
const rpsTotalRequests = new Counter('rps_total_requests');

const PROFILE = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
const PLAN = String(__ENV.LOAD_PLAN || (PROFILE === 'smoke' ? 'smoke' : 'rps-breakpoint')).toLowerCase();
const STRESS_LOGIN = String(__ENV.LOAD_STRESS_LOGIN || 'false').toLowerCase() === 'true';
const PEAK_RPS = Number(__ENV.LOAD_PEAK_RPS || 600);
const SPIKE_RPS = Number(__ENV.LOAD_SPIKE_RPS || 700);
const MAX_RPS = Number(__ENV.LOAD_MAX_RPS || 2000);
const CAPACITY_HOLD = String(__ENV.LOAD_STEP_HOLD || '20s');
const NO_ABORT = String(__ENV.LOAD_NO_ABORT || 'false').toLowerCase() === 'true';

function buildCapacityStages(maxRps) {
  const cap = Math.max(100, maxRps);
  const milestones = [100, 250, 500, 800, 1200, 1600].filter((m) => m < cap);
  milestones.push(cap);
  const stages = [];
  for (const target of milestones) {
    stages.push({ duration: '10s', target });
    stages.push({ duration: CAPACITY_HOLD, target });
  }
  stages.push({ duration: '10s', target: 0 });
  return stages;
}

function buildRpsOptions(plan) {
  const thresholds = {
    http_req_failed: ['rate<0.05'],
    rps_check_pass: ['rate>0.95'],
  };
  if (plan === 'smoke') {
    return {
      scenarios: {
        open_rps_stress: {
          executor: 'ramping-arrival-rate',
          startRate: 5,
          timeUnit: '1s',
          preAllocatedVUs: 6,
          maxVUs: 20,
          stages: [
            { duration: '2s', target: 15 },
            { duration: '2s', target: 15 },
          ],
        },
      },
      thresholds,
    };
  }
  if (plan === 'capacity-smoke') {
    return {
      scenarios: {
        open_rps_stress: {
          executor: 'ramping-arrival-rate',
          startRate: 10,
          timeUnit: '1s',
          preAllocatedVUs: 8,
          maxVUs: 30,
          stages: [
            { duration: '1s', target: 25 },
            { duration: '2s', target: 40 },
            { duration: '1s', target: 0 },
          ],
        },
      },
      thresholds: NO_ABORT
        ? thresholds
        : {
            http_req_failed: [{ threshold: 'rate<0.10', abortOnFail: true, delayAbortEval: '15s' }],
            http_req_duration: [{ threshold: 'p(95)<5000', abortOnFail: true, delayAbortEval: '15s' }],
          },
    };
  }
  if (plan === 'capacity-max') {
    return {
      scenarios: {
        open_rps_stress: {
          executor: 'ramping-arrival-rate',
          startRate: 50,
          timeUnit: '1s',
          preAllocatedVUs: Number(__ENV.LOAD_PREALLOC_VUS || 150),
          maxVUs: Number(__ENV.LOAD_MAX_VUS || 1000),
          stages: buildCapacityStages(MAX_RPS),
        },
      },
      thresholds: NO_ABORT
        ? {
            http_req_failed: ['rate<0.50'],
          }
        : {
            http_req_failed: [{ threshold: 'rate<0.10', abortOnFail: true, delayAbortEval: '15s' }],
            http_req_duration: [{ threshold: 'p(95)<5000', abortOnFail: true, delayAbortEval: '15s' }],
          },
    };
  }
  if (plan === 'rps-spike') {
    return {
      scenarios: {
        open_rps_stress: {
          executor: 'ramping-arrival-rate',
          startRate: 20,
          timeUnit: '1s',
          preAllocatedVUs: Number(__ENV.LOAD_PREALLOC_VUS || 80),
          maxVUs: Number(__ENV.LOAD_MAX_VUS || 400),
          stages: [
            { duration: '15s', target: 50 },
            { duration: '10s', target: 500 },
            { duration: '25s', target: 500 },
            { duration: '15s', target: 50 },
            { duration: '10s', target: SPIKE_RPS },
            { duration: '25s', target: SPIKE_RPS },
            { duration: '20s', target: 50 },
            { duration: '10s', target: 0 },
          ],
        },
      },
      thresholds,
    };
  }
  return {
    scenarios: {
      open_rps_stress: {
        executor: 'ramping-arrival-rate',
        startRate: 20,
        timeUnit: '1s',
        preAllocatedVUs: Number(__ENV.LOAD_PREALLOC_VUS || 80),
        maxVUs: Number(__ENV.LOAD_MAX_VUS || 400),
        stages: [
          { duration: '20s', target: 50 },
          { duration: '25s', target: 150 },
          { duration: '30s', target: 300 },
          { duration: '35s', target: 450 },
          { duration: '35s', target: PEAK_RPS },
          { duration: '15s', target: 0 },
        ],
      },
    },
    thresholds,
  };
}

export const options = buildRpsOptions(PLAN);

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

function hitCorePublic(baseUrl, targets, seq) {
  const step = seq % 5;
  let url = `${baseUrl}/api/v2/public/jobs?page=0&size=12`;
  if (step === 0) {
    url = `${baseUrl}/api/v2/public/jobs/discovery`;
  } else if (step === 2 && targets.jobs.length > 0) {
    const job = targets.jobs[seq % targets.jobs.length];
    url = `${baseUrl}/api/v2/public/jobs?page=0&size=1&jobId=${encodeURIComponent(job.jobId)}`;
  } else if (step === 3) {
    url = `${baseUrl}/api/v2/public/companies`;
  } else if (step === 4) {
    url = `${baseUrl}/api/v2/public/job-categories`;
  }
  const res = http.get(url, {
    headers: apiHeaders(''),
    tags: { service: 'core_public' },
  });
  svcCorePublicMs.add(res.timings.duration);
  rpsTotalRequests.add(1);
  const ok = check(res, { 'core public 200': (r) => r.status === 200 });
  rpsCheckPass.add(ok);
}

function hitCoreAuth(baseUrl, token, targets, seq) {
  if (!token) {
    hitCorePublic(baseUrl, targets, seq);
    return;
  }
  const url =
    seq % 2 === 0
      ? `${baseUrl}/api/v2/notifications?page=0&size=10`
      : `${baseUrl}/api/v2/cvs`;
  const res = http.get(url, {
    headers: apiHeaders(token),
    tags: { service: 'core_auth' },
  });
  svcCoreAuthMs.add(res.timings.duration);
  rpsTotalRequests.add(1);
  const ok = check(res, { 'core auth 200': (r) => r.status === 200 });
  rpsCheckPass.add(ok);
}

function hitAuthService(baseUrl, cfg, token, seq) {
  if (STRESS_LOGIN && cfg.candidateEmail && cfg.candidatePassword && seq % 30 === 14) {
    const res = http.post(
      `${baseUrl}/api/v2/auth/login`,
      JSON.stringify({
        email: cfg.candidateEmail,
        password: cfg.candidatePassword,
        clientType: 'WEB',
        deviceName: 'k6 RPS Stress',
      }),
      {
        headers: apiHeaders('', { 'Content-Type': 'application/json' }),
        tags: { service: 'auth_login' },
      }
    );
    svcAuthLoginMs.add(res.timings.duration);
    rpsTotalRequests.add(1);
    const ok = check(res, { 'auth login 200': (r) => r.status === 200 });
    rpsCheckPass.add(ok);
    return;
  }

  let url = `${baseUrl}/.well-known/jwks.json`;
  let hdrs = apiHeaders('');
  if (token) {
    url = seq % 2 === 0 ? `${baseUrl}/api/v2/auth/me` : `${baseUrl}/api/v2/auth/sessions`;
    hdrs = apiHeaders(token);
  }
  const res = http.get(url, {
    headers: hdrs,
    tags: { service: 'auth_service' },
  });
  svcAuthServiceMs.add(res.timings.duration);
  rpsTotalRequests.add(1);
  const ok = check(res, { 'auth service 200': (r) => r.status === 200 });
  rpsCheckPass.add(ok);
}

function hitAiService(baseUrl, token, targets, seq) {
  if (!token || !targets.cvVersionId || !targets.itJobVersionId) {
    hitCorePublic(baseUrl, targets, seq);
    return;
  }
  const res = http.post(
    `${baseUrl}/api/v2/matching-requests/preview`,
    JSON.stringify({
      cvVersionId: String(targets.cvVersionId),
      jobVersionId: String(targets.itJobVersionId),
    }),
    {
      headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
      tags: { service: 'ai_service' },
    }
  );
  svcAiPreviewMs.add(res.timings.duration);
  rpsTotalRequests.add(1);
  const ok = check(res, {
    'ai preview 200': (r) => r.status === 200,
    'ai preview has score': (r) => {
      const b = safeJson(r);
      return Boolean(b && typeof b.finalScore === 'number');
    },
  });
  rpsCheckPass.add(ok);
}

export default function (ctx) {
  const { cfg, token, targets } = ctx;
  const seq = exec.scenario.iterationInTest;
  const slot = seq % 20;

  if (slot <= 10) {
    hitCorePublic(cfg.baseUrl, targets, seq);
  } else if (slot <= 13) {
    hitCoreAuth(cfg.baseUrl, token, targets, seq);
  } else if (slot <= 16) {
    hitAuthService(cfg.baseUrl, cfg, token, seq);
  } else {
    hitAiService(cfg.baseUrl, token, targets, seq);
  }
}

export function handleSummary(data) {
  const peakTargetRps =
    PLAN === 'capacity-max'
      ? MAX_RPS
      : PLAN === 'capacity-smoke'
        ? 40
        : PLAN === 'rps-spike'
          ? SPIKE_RPS
          : PLAN === 'smoke'
            ? 15
            : PEAK_RPS;
  const maxVus =
    PLAN === 'capacity-max'
      ? Number(__ENV.LOAD_MAX_VUS || 1000)
      : PLAN === 'smoke'
        ? 20
        : PLAN === 'capacity-smoke'
          ? 30
          : Number(__ENV.LOAD_MAX_VUS || 400);
  const defaultOut = PLAN.startsWith('capacity') ? 'summary-capacity.json' : 'summary-rps.json';
  return buildStructuredSummary(PLAN, PLAN, data, defaultOut, {
    plan: PLAN,
    peakTargetRps,
    maxTargetRps: peakTargetRps,
    maxVus,
    stressLogin: STRESS_LOGIN,
  });
}
