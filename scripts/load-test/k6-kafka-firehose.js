import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Gauge, Rate, Trend } from 'k6/metrics';
import {
  apiHeaders,
  buildStructuredSummary,
  getConfig,
  login,
  randomUuid,
  safeJson,
} from './lib/common.js';

const FIXTURES_DIR = String(__ENV.LOAD_FIXTURES_DIR || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
const FALLBACK_PDF = open('./fixtures/synthetic-cv.pdf', 'b');

const PDF_TIERS = FIXTURES_DIR
  ? [
      { tier: 'light', filename: 'cv-light-text.pdf', bytes: open(`${FIXTURES_DIR}/cv-light-text.pdf`, 'b') },
      { tier: '2mb', filename: 'cv-heavy-text-2mb.pdf', bytes: open(`${FIXTURES_DIR}/cv-heavy-text-2mb.pdf`, 'b') },
      { tier: '5mb', filename: 'cv-heavy-text-5mb.pdf', bytes: open(`${FIXTURES_DIR}/cv-heavy-text-5mb.pdf`, 'b') },
      { tier: '8mb', filename: 'cv-heavy-text-8mb.pdf', bytes: open(`${FIXTURES_DIR}/cv-heavy-text-8mb.pdf`, 'b') },
      { tier: 'ocr', filename: 'cv-scan-ocr-2page.pdf', bytes: open(`${FIXTURES_DIR}/cv-scan-ocr-2page.pdf`, 'b') },
    ]
  : [{ tier: 'light', filename: 'synthetic-cv.pdf', bytes: FALLBACK_PDF }];

const firehoseUploadMs = new Trend('firehose_upload_ms', true);
const firehoseUploadLightMs = new Trend('firehose_upload_light_ms', true);
const firehoseUpload2mbMs = new Trend('firehose_upload_2mb_ms', true);
const firehoseUpload5mbMs = new Trend('firehose_upload_5mb_ms', true);
const firehoseUpload8mbMs = new Trend('firehose_upload_8mb_ms', true);
const firehoseUploadOcrMs = new Trend('firehose_upload_ocr_ms', true);

const firehoseUploadedCvs = new Counter('firehose_uploaded_cvs');
const firehoseUploadedBytes = new Counter('firehose_uploaded_bytes');
const firehoseUploadSuccess = new Rate('firehose_upload_success');

const firehoseDrainDurationMs = new Gauge('firehose_drain_duration_ms');
const firehoseDrainedCvs = new Gauge('firehose_drained_cvs');
const firehoseFailedCvs = new Gauge('firehose_failed_cvs');
const firehoseDrainRateCvPerMin = new Gauge('firehose_drain_rate_cv_per_min');

const PROFILE = String(__ENV.LOAD_PROFILE || 'standard').toLowerCase();
const PLAN = String(__ENV.LOAD_PLAN || (PROFILE === 'smoke' ? 'smoke' : 'kafka-firehose')).toLowerCase();
const FIREHOSE_VUS = PLAN === 'smoke' ? Number(__ENV.LOAD_SMOKE_VUS || 2) : Number(__ENV.LOAD_FIREHOSE_VUS || 30);
const FIREHOSE_COUNT = PLAN === 'smoke' ? Number(__ENV.LOAD_FIREHOSE_COUNT || 5) : Number(__ENV.LOAD_FIREHOSE_COUNT || 300);

export const options = {
  teardownTimeout: '6m',
  scenarios: {
    producer_storm: {
      executor: 'shared-iterations',
      exec: 'runProducerStorm',
      vus: Math.min(FIREHOSE_VUS, FIREHOSE_COUNT),
      iterations: FIREHOSE_COUNT,
      maxDuration: PLAN === 'smoke' ? '60s' : String(__ENV.LOAD_FIREHOSE_MAX_DURATION || '10m'),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    firehose_upload_ms: ['p(95)<2500'],
    firehose_upload_success: ['rate>0.98'],
  },
};

function recordTierUpload(tier, durationMs) {
  firehoseUploadMs.add(durationMs, { pdf_tier: tier });
  if (tier === 'light') firehoseUploadLightMs.add(durationMs);
  else if (tier === '2mb') firehoseUpload2mbMs.add(durationMs);
  else if (tier === '5mb') firehoseUpload5mbMs.add(durationMs);
  else if (tier === '8mb') firehoseUpload8mbMs.add(durationMs);
  else if (tier === 'ocr') firehoseUploadOcrMs.add(durationMs);
}

export function setup() {
  const cfg = getConfig();
  let token = cfg.candidateToken;
  if (!token && cfg.candidateEmail && cfg.candidatePassword) {
    token = login(cfg.baseUrl, cfg.candidateEmail, cfg.candidatePassword);
  }
  if (!token) {
    throw new Error(
      'Kafka firehose test requires LOAD_CANDIDATE_TOKEN or LOAD_CANDIDATE_EMAIL + LOAD_CANDIDATE_PASSWORD.'
    );
  }
  return {
    cfg,
    token,
    runPrefix: `k6-fh-${randomUuid().slice(0, 8)}`,
  };
}

export function runProducerStorm(ctx) {
  const { cfg, token, runPrefix } = ctx;
  const seq = exec.scenario.iterationInTest;
  const fixture = PDF_TIERS[seq % PDF_TIERS.length];
  const title = `${runPrefix} [${fixture.tier}] #${seq + 1}`;

  const uploadRes = http.post(
    `${cfg.baseUrl}/api/v2/cvs`,
    {
      title,
      externalAiConsent: 'false',
      file: http.file(fixture.bytes, `fh-${fixture.tier}-${seq + 1}.pdf`, 'application/pdf'),
    },
    {
      headers: apiHeaders(token),
      tags: { endpoint: 'cv_upload_firehose', pdf_tier: fixture.tier },
      timeout: '60s',
    }
  );
  recordTierUpload(fixture.tier, uploadRes.timings.duration);

  const ok = check(uploadRes, {
    'firehose upload accepted': (r) => r.status === 200 || r.status === 201,
    'firehose upload has cvVersionId': (r) => {
      const b = safeJson(r);
      return Boolean(b && b.cvId !== undefined && b.activeVersion && b.activeVersion.cvVersionId !== undefined);
    },
  });
  firehoseUploadSuccess.add(ok);
  if (ok) {
    firehoseUploadedCvs.add(1);
    firehoseUploadedBytes.add(fixture.bytes.byteLength);
  }
}

export function teardown(ctx) {
  const { cfg, token, runPrefix } = ctx;
  const pollMs = Math.max(50, Number(__ENV.LOAD_DRAIN_POLL_MS || (PLAN === 'smoke' ? 100 : 1000)));
  const timeoutMs = Math.max(5000, Number(__ENV.LOAD_DRAIN_TIMEOUT_MS || 300000));
  const terminalDone = new Set(['PARSED', 'NEEDS_REVIEW', 'CONFIRMED']);
  const terminalFail = new Set(['FAILED', 'REJECTED']);

  const t0 = Date.now();
  const deadline = t0 + timeoutMs;
  let matchedCvs = [];
  let doneCount = 0;
  let failedCount = 0;

  while (Date.now() < deadline) {
    const res = http.get(`${cfg.baseUrl}/api/v2/cvs`, {
      headers: apiHeaders(token),
      tags: { endpoint: 'firehose_drain_poll' },
    });
    if (res.status === 200) {
      const body = safeJson(res);
      const list = Array.isArray(body) ? body : body && Array.isArray(body.items) ? body.items : [];
      matchedCvs = list.filter((cv) => cv && typeof cv.title === 'string' && cv.title.startsWith(runPrefix));
      doneCount = 0;
      failedCount = 0;
      for (const cv of matchedCvs) {
        const st = cv.activeVersion && cv.activeVersion.processingStatus ? String(cv.activeVersion.processingStatus) : '';
        if (terminalDone.has(st)) doneCount += 1;
        else if (terminalFail.has(st)) failedCount += 1;
      }
      if (matchedCvs.length > 0 && doneCount + failedCount >= matchedCvs.length) {
        break;
      }
    }
    sleep(pollMs / 1000);
  }

  const drainMs = Math.max(1, Date.now() - t0);
  const drainRate = Number((((doneCount + failedCount) / (drainMs / 1000.0)) * 60.0).toFixed(2));
  firehoseDrainDurationMs.add(drainMs);
  firehoseDrainedCvs.add(doneCount);
  firehoseFailedCvs.add(failedCount);
  firehoseDrainRateCvPerMin.add(drainRate);

  if (cfg.cleanupCvs) {
    for (const cv of matchedCvs) {
      const cvId = String(cv.cvId);
      const ver = cv.version !== undefined && cv.version !== null ? String(cv.version) : '1';
      http.del(
        `${cfg.baseUrl}/api/v2/cvs/${encodeURIComponent(cvId)}?version=${encodeURIComponent(ver)}`,
        null,
        {
          headers: apiHeaders(token),
          tags: { endpoint: 'firehose_cleanup_delete' },
          responseCallback: http.expectedStatuses(200, 204, 404, 409),
        }
      );
    }
  }
}

export function handleSummary(data) {
  return buildStructuredSummary(PLAN, PLAN, data, 'summary-firehose.json', {
    plan: PLAN,
    targetCount: FIREHOSE_COUNT,
    vus: FIREHOSE_VUS,
    fixturesDir: FIXTURES_DIR || 'built-in-fallback',
  });
}
