import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  apiHeaders,
  buildStructuredSummary,
  discoverTargets,
  getConfig,
  login,
  randomUuid,
  safeJson,
} from './lib/common.js';

const FIXTURES_DIR = String(__ENV.LOAD_FIXTURES_DIR || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
const FALLBACK_PDF = open('./fixtures/synthetic-cv.pdf', 'b');

const PDF_POOL = FIXTURES_DIR
  ? {
      light: {
        tier: 'light',
        filename: 'cv-light-text.pdf',
        bytes: open(`${FIXTURES_DIR}/cv-light-text.pdf`, 'b'),
      },
      heavy2mb: {
        tier: '2mb',
        filename: 'cv-heavy-text-2mb.pdf',
        bytes: open(`${FIXTURES_DIR}/cv-heavy-text-2mb.pdf`, 'b'),
      },
      heavy5mb: {
        tier: '5mb',
        filename: 'cv-heavy-text-5mb.pdf',
        bytes: open(`${FIXTURES_DIR}/cv-heavy-text-5mb.pdf`, 'b'),
      },
      ocr: {
        tier: 'ocr',
        filename: 'cv-scan-ocr-2page.pdf',
        bytes: open(`${FIXTURES_DIR}/cv-scan-ocr-2page.pdf`, 'b'),
      },
    }
  : {
      light: {
        tier: 'light',
        filename: 'synthetic-cv.pdf',
        bytes: FALLBACK_PDF,
      },
      heavy2mb: {
        tier: 'light',
        filename: 'synthetic-cv.pdf',
        bytes: FALLBACK_PDF,
      },
      heavy5mb: {
        tier: 'light',
        filename: 'synthetic-cv.pdf',
        bytes: FALLBACK_PDF,
      },
      ocr: {
        tier: 'light',
        filename: 'synthetic-cv.pdf',
        bytes: FALLBACK_PDF,
      },
    };

const APPLY_PAIRS_RAW = __ENV.LOAD_APPLY_PAIRS_JSON ? open(__ENV.LOAD_APPLY_PAIRS_JSON) : '';
const APPLY_PAIRS = APPLY_PAIRS_RAW ? JSON.parse(APPLY_PAIRS_RAW) : [];

const cvUploadApiMs = new Trend('cv_upload_api_ms', true);
const cvUploadLightMs = new Trend('cv_upload_light_ms', true);
const cvUpload2mbMs = new Trend('cv_upload_2mb_ms', true);
const cvUpload5mbMs = new Trend('cv_upload_5mb_ms', true);
const cvUploadOcrMs = new Trend('cv_upload_ocr_ms', true);

const cvAsyncParseMs = new Trend('cv_async_parse_ms', true);
const cvParseLightMs = new Trend('cv_parse_light_ms', true);
const cvParse2mbMs = new Trend('cv_parse_2mb_ms', true);
const cvParse5mbMs = new Trend('cv_parse_5mb_ms', true);
const cvParseOcrMs = new Trend('cv_parse_ocr_ms', true);

const cvConfirmSyncMs = new Trend('cv_confirm_sync_ms', true);
const matchingPreviewMs = new Trend('matching_preview_ms', true);
const applicationAsyncMatchMs = new Trend('application_async_match_ms', true);
const cvParseSuccess = new Rate('cv_parse_success');
const applicationMatchSuccess = new Rate('application_match_success');
const cvParsedTotal = new Counter('cv_parsed_total');

const PROFILE = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
const PLAN = String(__ENV.LOAD_PLAN || PROFILE).toLowerCase();
const SKIP_CONFIRM = String(__ENV.LOAD_SKIP_CONFIRM || 'false').toLowerCase() === 'true';
const WORKER_LABEL = String(__ENV.LOAD_WORKER_LABEL || '');

function buildAsyncScenarios(plan) {
  if (plan === 'smoke') {
    return {
      cv_kafka_pipeline: {
        executor: 'per-vu-iterations',
        exec: 'runCvPipeline',
        vus: Number(__ENV.LOAD_SMOKE_VUS || 2),
        iterations: Number(__ENV.LOAD_SMOKE_ITERATIONS || 1),
        maxDuration: String(__ENV.LOAD_SMOKE_MAX_DURATION || '60s'),
      },
    };
  }
  if (plan === 'kafka-burst') {
    return {
      cv_kafka_pipeline: {
        executor: 'shared-iterations',
        exec: 'runCvPipeline',
        vus: Number(__ENV.LOAD_BURST_VUS || 20),
        iterations: Number(__ENV.LOAD_BURST_COUNT || 100),
        maxDuration: String(__ENV.LOAD_BURST_MAX_DURATION || '10m'),
      },
    };
  }
  if (plan === 'ocr-heavy-scale') {
    return {
      cv_kafka_pipeline: {
        executor: 'shared-iterations',
        exec: 'runCvPipeline',
        vus: Number(__ENV.LOAD_OCR_VUS || 10),
        iterations: Number(__ENV.LOAD_OCR_COUNT || 30),
        maxDuration: String(__ENV.LOAD_OCR_MAX_DURATION || '10m'),
      },
    };
  }
  return {
    cv_kafka_pipeline: {
      executor: 'ramping-vus',
      exec: 'runCvPipeline',
      startVUs: 0,
      stages: [
        { duration: String(__ENV.LOAD_ASYNC_STAGE1_RAMP || '15s'), target: Number(__ENV.LOAD_ASYNC_STAGE1_VUS || 5) },
        { duration: String(__ENV.LOAD_ASYNC_STAGE1_HOLD || '30s'), target: Number(__ENV.LOAD_ASYNC_STAGE1_VUS || 5) },
        { duration: String(__ENV.LOAD_ASYNC_STAGE2_RAMP || '15s'), target: Number(__ENV.LOAD_ASYNC_STAGE2_VUS || 10) },
        { duration: String(__ENV.LOAD_ASYNC_STAGE2_HOLD || '30s'), target: Number(__ENV.LOAD_ASYNC_STAGE2_VUS || 10) },
        { duration: String(__ENV.LOAD_ASYNC_STAGE3_RAMP || '15s'), target: Number(__ENV.LOAD_ASYNC_STAGE3_VUS || 15) },
        { duration: String(__ENV.LOAD_ASYNC_STAGE3_HOLD || '20s'), target: Number(__ENV.LOAD_ASYNC_STAGE3_VUS || 15) },
        { duration: String(__ENV.LOAD_ASYNC_COOLDOWN || '15s'), target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  };
}

const cvScenarios = buildAsyncScenarios(PLAN);

if (Array.isArray(APPLY_PAIRS) && APPLY_PAIRS.length > 0) {
  cvScenarios.async_apply_match = {
    executor: 'shared-iterations',
    exec: 'runApplyMatch',
    vus: Math.min(Number(__ENV.LOAD_APPLY_VUS || 5), APPLY_PAIRS.length),
    iterations: APPLY_PAIRS.length,
    maxDuration: String(__ENV.LOAD_APPLY_MAX_DURATION || '2m'),
  };
}

const parseThresholdMs = PLAN === 'ocr-heavy-scale' || PLAN === 'kafka-burst' ? 120000 : 30000;

export const options = {
  scenarios: cvScenarios,
  thresholds: {
    http_req_failed: ['rate<0.02'],
    cv_upload_api_ms: ['p(95)<2500'],
    cv_async_parse_ms: [`p(95)<${parseThresholdMs}`],
    matching_preview_ms: ['p(95)<1000'],
    cv_parse_success: ['rate>0.98'],
  },
};

const BURST_MIX = ['light', 'heavy2mb', 'heavy5mb', 'light', 'heavy2mb', 'heavy5mb', 'heavy2mb', 'light', 'heavy2mb', 'heavy5mb'];
const STANDARD_MIX = [
  'light', 'heavy2mb', 'heavy5mb', 'ocr', 'light',
  'heavy2mb', 'heavy5mb', 'light', 'heavy2mb', 'ocr',
  'light', 'heavy2mb', 'heavy5mb', 'light', 'heavy2mb',
  'ocr', 'heavy2mb', 'light', 'heavy5mb', 'heavy2mb',
];

function selectFixtureForIteration(plan, seqIndex) {
  if (plan === 'ocr-heavy-scale') {
    return PDF_POOL.ocr;
  }
  if (plan === 'kafka-burst') {
    return PDF_POOL[BURST_MIX[seqIndex % BURST_MIX.length]];
  }
  if (plan === 'smoke') {
    const order = [PDF_POOL.light, PDF_POOL.heavy2mb, PDF_POOL.heavy5mb, PDF_POOL.ocr];
    return order[seqIndex % order.length];
  }
  return PDF_POOL[STANDARD_MIX[seqIndex % STANDARD_MIX.length]];
}

function recordTierUpload(tier, durationMs) {
  cvUploadApiMs.add(durationMs, { pdf_tier: tier });
  if (tier === 'light') cvUploadLightMs.add(durationMs);
  else if (tier === '2mb') cvUpload2mbMs.add(durationMs);
  else if (tier === '5mb') cvUpload5mbMs.add(durationMs);
  else if (tier === 'ocr') cvUploadOcrMs.add(durationMs);
}

function recordTierParse(tier, durationMs) {
  cvAsyncParseMs.add(durationMs, { pdf_tier: tier });
  if (tier === 'light') cvParseLightMs.add(durationMs);
  else if (tier === '2mb') cvParse2mbMs.add(durationMs);
  else if (tier === '5mb') cvParse5mbMs.add(durationMs);
  else if (tier === 'ocr') cvParseOcrMs.add(durationMs);
}

export function setup() {
  const cfg = getConfig();
  let token = cfg.candidateToken;
  if (!token && cfg.candidateEmail && cfg.candidatePassword) {
    token = login(cfg.baseUrl, cfg.candidateEmail, cfg.candidatePassword);
  }
  if (!token) {
    throw new Error(
      'Async Kafka load test requires LOAD_CANDIDATE_TOKEN or LOAD_CANDIDATE_EMAIL + LOAD_CANDIDATE_PASSWORD.'
    );
  }
  const targets = discoverTargets(cfg.baseUrl, token, {
    cvVersionId: cfg.cvVersionId,
    jobVersionId: cfg.jobVersionId,
  });
  return {
    cfg,
    token,
    itJobVersionId: targets.itJobVersionId,
  };
}

export function runCvPipeline(ctx) {
  const { cfg, token, itJobVersionId } = ctx;
  const baseUrl = cfg.baseUrl;
  const pollSec = cfg.pollIntervalMs / 1000;
  const effectiveTimeoutMs =
    PLAN === 'ocr-heavy-scale' || PLAN === 'kafka-burst'
      ? Math.max(cfg.parseTimeoutMs, 120000)
      : cfg.parseTimeoutMs;

  const seqIndex = exec.scenario.iterationInTest;
  const fixture = selectFixtureForIteration(PLAN, seqIndex);

  // 1. Multipart PDF upload (externalAiConsent is ALWAYS false)
  const tStart = Date.now();
  const uploadRes = http.post(
    `${baseUrl}/api/v2/cvs`,
    {
      title: `k6 ${PLAN} [${fixture.tier}] VU${__VU} I${__ITER}`,
      externalAiConsent: 'false',
      file: http.file(fixture.bytes, `k6-${fixture.tier}-vu${__VU}-i${__ITER}.pdf`, 'application/pdf'),
    },
    {
      headers: apiHeaders(token),
      tags: { endpoint: 'cv_upload', pdf_tier: fixture.tier },
      timeout: '60s',
    }
  );
  recordTierUpload(fixture.tier, uploadRes.timings.duration);

  const uploadBody = safeJson(uploadRes);
  const cvId = uploadBody && uploadBody.cvId !== undefined ? String(uploadBody.cvId) : '';
  const cvVersionId =
    uploadBody && uploadBody.activeVersion && uploadBody.activeVersion.cvVersionId !== undefined
      ? String(uploadBody.activeVersion.cvVersionId)
      : '';

  const uploadedOk = check(uploadRes, {
    'cv upload accepted (200/201)': (r) => r.status === 200 || r.status === 201,
    'cv upload returned cvId & cvVersionId': () => Boolean(cvId && cvVersionId),
  });
  if (!uploadedOk) {
    cvParseSuccess.add(false);
    return;
  }

  // 2. Poll AI service until Kafka worker persists ParsedCV revision
  let revisionId = '';
  const deadline = Date.now() + effectiveTimeoutMs;
  while (Date.now() < deadline) {
    const pollRes = http.get(`${baseUrl}/api/v2/parsed-cvs/${encodeURIComponent(cvVersionId)}`, {
      headers: apiHeaders(token),
      tags: { endpoint: 'parsed_cv_poll', pdf_tier: fixture.tier },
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
    cvParseSuccess.add(false);
    cleanupCv(baseUrl, token, cvId, cfg.cleanupCvs);
    return;
  }
  recordTierParse(fixture.tier, Date.now() - tStart);
  cvParseSuccess.add(true);
  cvParsedTotal.add(1);

  if (!SKIP_CONFIRM) {
    // 3. Confirm ParsedCV and wait for Core status projection CONFIRMED
    const tConfirmStart = Date.now();
    const confirmRes = http.post(
      `${baseUrl}/api/v2/parsed-cvs/${encodeURIComponent(cvVersionId)}/confirm`,
      JSON.stringify({ expectedRevisionId: revisionId }),
      {
        headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
        tags: { endpoint: 'parsed_cv_confirm', pdf_tier: fixture.tier },
      }
    );
    const confirmOk = check(confirmRes, {
      'parsed cv confirm 200': (r) => r.status === 200,
    });

    if (confirmOk) {
      const confirmDeadline = Date.now() + effectiveTimeoutMs;
      while (Date.now() < confirmDeadline) {
        const cvRes = http.get(`${baseUrl}/api/v2/cvs/${encodeURIComponent(cvId)}`, {
          headers: apiHeaders(token),
          tags: { endpoint: 'cv_status_poll', pdf_tier: fixture.tier },
        });
        const cvBody = cvRes.status === 200 ? safeJson(cvRes) : null;
        if (
          cvBody &&
          cvBody.activeVersion &&
          cvBody.activeVersion.processingStatus === 'CONFIRMED'
        ) {
          cvConfirmSyncMs.add(Date.now() - tConfirmStart);
          break;
        }
        sleep(pollSec);
      }
    }

    // 4. Matching preview (NFR-003) on confirmed CV against IT JD
    if (itJobVersionId) {
      const previewRes = http.post(
        `${baseUrl}/api/v2/matching-requests/preview`,
        JSON.stringify({
          cvVersionId,
          jobVersionId: itJobVersionId,
        }),
        {
          headers: apiHeaders(token, { 'Content-Type': 'application/json' }),
          tags: { endpoint: 'matching_preview', pdf_tier: fixture.tier },
        }
      );
      matchingPreviewMs.add(previewRes.timings.duration);
      check(previewRes, {
        'async pipeline matching preview 200': (r) => r.status === 200,
        'async pipeline matching preview score': (r) => {
          const b = safeJson(r);
          return Boolean(b && typeof b.finalScore === 'number');
        },
      });
    }
  }

  // 5. Cleanup synthetic CV so QA database/MinIO do not accumulate bloat
  cleanupCv(baseUrl, token, cvId, cfg.cleanupCvs);
}

function cleanupCv(baseUrl, token, cvId, shouldCleanup) {
  if (!shouldCleanup || !cvId) {
    return;
  }
  const curRes = http.get(`${baseUrl}/api/v2/cvs/${encodeURIComponent(cvId)}`, {
    headers: apiHeaders(token),
    tags: { endpoint: 'cv_get_for_delete' },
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
        tags: { endpoint: 'cv_delete_cleanup' },
        responseCallback: http.expectedStatuses(200, 204, 404, 409),
      }
    );
  }
}

export function runApplyMatch(ctx) {
  const { cfg } = ctx;
  const idx = __ITER;
  if (idx >= APPLY_PAIRS.length) {
    return;
  }
  const pair = APPLY_PAIRS[idx];
  const baseUrl = cfg.baseUrl;
  const candidateToken = String(pair.token || ctx.token);
  const viewerToken = String(pair.viewerToken || candidateToken);
  const pollSec = cfg.pollIntervalMs / 1000;

  const tStart = Date.now();
  const applyRes = http.post(
    `${baseUrl}/api/v2/candidate/applications`,
    JSON.stringify({
      jobId: String(pair.jobId),
      cvId: String(pair.cvId),
      cvVersionId: String(pair.cvVersionId),
      consentAccepted: true,
      policyVersion: String(pair.policyVersion || 'demo-cv-sharing-v1'),
      coverLetter: 'k6 async Kafka matching load test application',
    }),
    {
      headers: apiHeaders(candidateToken, {
        'Content-Type': 'application/json',
        'Idempotency-Key': `k6-apply-${pair.jobId}-${pair.cvId}-${randomUuid()}`,
      }),
      tags: { endpoint: 'application_apply' },
    }
  );
  const applyBody = applyRes.status === 201 || applyRes.status === 200 ? safeJson(applyRes) : null;
  const applicationId = applyBody && applyBody.applicationId ? String(applyBody.applicationId) : '';
  if (!applicationId) {
    applicationMatchSuccess.add(false);
    return;
  }

  let matched = false;
  const deadline = Date.now() + cfg.parseTimeoutMs;
  while (Date.now() < deadline) {
    const matchRes = http.get(`${baseUrl}/api/v2/applications/${encodeURIComponent(applicationId)}/match`, {
      headers: apiHeaders(viewerToken),
      tags: { endpoint: 'application_match_poll' },
      responseCallback: http.expectedStatuses(200, 400, 404, 409),
    });
    if (matchRes.status === 200) {
      const mBody = safeJson(matchRes);
      if (mBody && (mBody.status === 'COMPLETED' || mBody.status === 'DEGRADED')) {
        matched = true;
        break;
      }
    }
    sleep(pollSec);
  }

  if (matched) {
    applicationAsyncMatchMs.add(Date.now() - tStart);
  }
  applicationMatchSuccess.add(matched);
}

export function handleSummary(data) {
  const durationMs =
    data && data.state && typeof data.state.testRunDurationMs === 'number'
      ? data.state.testRunDurationMs
      : 0;
  const parsedCount =
    data &&
    data.metrics &&
    data.metrics.cv_parsed_total &&
    data.metrics.cv_parsed_total.values &&
    typeof data.metrics.cv_parsed_total.values.count === 'number'
      ? data.metrics.cv_parsed_total.values.count
      : 0;
  const throughputCvPerMin =
    durationMs > 0 ? Number(((parsedCount / (durationMs / 1000.0)) * 60.0).toFixed(2)) : 0;

  return buildStructuredSummary(PLAN, PROFILE, data, 'summary-async.json', {
    plan: PLAN,
    workerLabel: WORKER_LABEL,
    fixturesDir: FIXTURES_DIR || 'built-in-fallback',
    skipConfirm: SKIP_CONFIRM,
    applyPairsCount: Array.isArray(APPLY_PAIRS) ? APPLY_PAIRS.length : 0,
    cleanupCvs: String(__ENV.LOAD_CLEANUP_CVS || 'true').toLowerCase() !== 'false',
    throughputCvPerMin,
  });
}
