# Executable architecture baseline

This file is the canonical, versioned architecture baseline for the codebase.
Material under the ignored `docs/` working directory may provide design context,
but it must not override this file. In particular, Kafka supersedes older
broker references that may still exist in local working notes.

Thesis title confirmed by the author on 2026-10-19: **Phát triển hệ thống hỗ trợ tuyển dụng thông minh sử dụng ReactJS, TypeScript và Spring Boot kết hợp Rule-based & AI trong phân tích CV và đối sánh ứng viên.** This supersedes the 2026-09-07 title; the service boundaries and implementation scope below remain the architecture baseline. The current five-chapter report outline is recorded in local docs/51.

| Project | Runtime | Owns | Must not own |
|---|---|---|---|
| `web` | React/Vite | Browser UI and feature state | Credentials, business persistence, direct service URLs |
| `gateway-service` | Spring Cloud Gateway WebFlux | Routing, edge JWT validation, CORS, correlation ID | Business logic or database |
| `auth-service` | Spring Boot + jOOQ | Account, credential, global role, JWT and session family | Candidate profile, Company, CV, Job or Application |
| `core-service` | Spring Boot + jOOQ | Candidate/Recruiter profile, recruitment workflow, job category catalog and CV access/erasure | Password/token, parsing, skill taxonomy or matching algorithm |
| `ai-service` | FastAPI + SQLAlchemy/Alembic | Parsing, taxonomy, processing task, matching and research records | Credential or recruitment workflow |
| AI worker process | Same AI codebase/image | Kafka event consumption and task execution | Public business API |

Implementation status as of the 2026-12-12 source review: `ai-service/start.sh`
starts the worker, outbox relay and API as three separate processes in the same container. Independent
worker deployment/scaling is a proposed improvement, not a verified capability.
As of 2026-12-06, public matching uses deterministic rule/keyword baseline-v7 with
penalty-v1 critical-requirement penalties, partial related-skill credit (via taxonomy
`RELATED` and parent-child relations), rubric confidence scoring, and relevant,
non-overlapping experience intervals with conservative language proficiency checks.
baseline-v7 ranks degrees (a higher degree satisfies a lower requirement), scores only
required education/language items (preferred ones are reported, not penalised), reads
each language's level from its own part of a shared sentence, shares one role-family
classifier between CV and JD parsing, and reports DEGRADED (suppressing star ratings in
UI presentation) when a JD lacks required skills or CV/JD evidence is insufficient.
CV parsing emits bounded spelling warnings scoped to non-versioned tokens and OCR
homoglyphs. Preview scores the confirmed CV revision after verifying live CV/JD status
and checking JD public-preview eligibility through Core's internal
`GET /api/v2/jobs/versions/{jobVersionId}/preview-access` endpoint (denied at Gateway;
requires `PUBLISHED` job, `ACTIVE` company, active version, and un-expired deadline),
mirroring application worker guards.
Results record CV/JD revision IDs and the calculation month; skill claims carry source
page/text offsets. Confirmed unfamiliar skills are scoped to the JobVersion and
require exact names plus CV source evidence to count as hits. SYSTEM_ADMIN can
create/edit/approve/merge/reject/defer/reopen job categories and skills with required
reasons, optimistic versions and before/after history. Skill type/category and
relations are validated at the AI boundary. Review CAS versions and published
taxonomy versions are separate; only changed ACTIVE definitions publish immutable
snapshots for new parses. Historical inputs/results remain unchanged. A complete
occurrence ledger, local suggestion candidates/audit, career classification
suggestions and controlled reprocessing are now implemented (B2/B3/B4/C1).
Reprocessing creates reviewable revisions and preserves immutable application
snapshots; external suggestions remain optional, consent/budget gated and
subject to manual confirmation. Current release gates and their limitations
are recorded in docs/45-release-readiness-2026-10-07.md.
Parsers retain source locations beyond skills
where available and report partial evidence when locations cannot be resolved.
AI API/worker events use a transactional outbox. Storage read failures use bounded
retries without publishing an early FAILED projection; persistence failures roll
back for Kafka retry. Candidate-owned transient CV failures can be retried
through Core with an atomic queue/outbox write, optimistic concurrency and a
processing generation fencing old commands/results; the same file and source
version are retained, and successful parsing still requires user confirmation.
Core classification snapshots permit manual publication/application outside IT
without ParsedJD or an AI score/ranking; backend guards enforce this boundary.
Core V30 extends recruitment stages from SHORTLISTED through INTERVIEW, OFFERED
and HIRED. Active stages permit candidate withdrawal with CV-access revocation;
HIRED, REJECTED and WITHDRAWN are terminal. Application list projections use the
submitted JobVersion title. Candidate profile summaries and name/email search
require APPLICATION_ONLY visibility and a live CV access grant.
Core V31 adds an audited SYSTEM_ADMIN company approval workflow with optimistic
versions. Approval changes PENDING to ACTIVE without asserting legal verification.
Publication, all public job projections and new applications require an ACTIVE
company. Existing rows remain intact; previously published jobs of non-ACTIVE
companies stay hidden until approval. Draft preparation remains available.
Candidate erasure/revocation/withdrawal immediately blocks related PDF/score
access; durable erasure queues and AI tombstones remove derived data and prevent
late results from restoring it. Core owns job categories; AI owns skill taxonomy.
Frontend singleflight refresh uses existing Auth rotation and preserves drafts
on transient errors. Account/company suspension and Admin DLQ/retry screens are
deferred from the first release.
The worker can record local semantic/hybrid shadow results with pinned embedding
revision, input/taxonomy lineage and baseline fallback. Shadow does not replace
public scoring; independently annotated evaluation and selection of weights or
the primary matching method remain work items.
PostgreSQL/Compose runtime gates require a running Docker engine.
An offline research runner now compares baseline, pinned multilingual MiniLM embeddings
and a fixed 80/20 hybrid; it does not replace production scoring or supply human labels.
The rules below state architectural invariants;
their presence in this document is not proof that every runtime path satisfies them.

Authenticated company invitation acceptance uses an Auth endpoint for the role grant.
Auth verifies the account and delegates invitation validation and membership creation
to Core over HTTP (default `CORE_SERVICE_URL=http://core-service:8082`). Core commits
membership before Auth adds `RECRUITER` to the same user. The gateway blocks the
service-only Core endpoint. The same recipient can retry the accepted link while
membership is active, and Web refreshes the session to obtain both roles.

## Backend code map

Use this layout guide when locating or adding backend code:

| Service | Internal layout | Where to look |
|---|---|---|
| `gateway-service` | WebFlux edge (`filter/`, `security/`) | Routes in `gateway-service/src/main/resources/application.yml`; edge JWT checks in `security/GatewaySecurityConfig.java`; `X-Correlation-Id` in `filter/CorrelationIdFilter.java` |
| `auth-service` | `auth/` (HTTP/security edge) + `user/` (`application/`, `domain/`, `infrastructure/`) + `shared/` | Controllers & JWT/RSA config in `auth/api/`, `auth/config/`; registration, login, recovery, sessions & Google sign-in in `user/`; `ApiError`, `CorrelationIdFilter`, `SubjectId`, `TimeConfig` in `shared/`; Flyway SQL in `auth-service/src/main/resources/db/migration/` |
| `core-service` | Package-by-feature (`api/`, `application/`, `domain/`, `infrastructure/`) + `shared/` | Feature flows in `application/`, `candidate/`, `catalog/`, `cv/`, `dashboard/`, `job/`, `notification/`, `recruiter/`, `reprocessing/`; shared Outbox (`KafkaOutboxRelay`, `JooqOutboxEventRepository`, `OutboxEventRepository`, `PrivacyEvent`), ObjectStorage (`ObjectStorage`, `MinioObjectStorage`, `MinioStorageConfig`), security & time config in `shared/`; Flyway SQL in `core-service/src/main/resources/db/migration/` |
| `ai-service` | Feature packages under `app/` + entrypoints at `app/` root | Production entrypoints: `app/main.py` (FastAPI), `app/worker.py` (Kafka consumer), `app/outbox.py` (relay); workflows in `app/{career,cv,jd,matching,reprocessing,task,taxonomy}/`; LLM transports, extraction policy, masking, usage, evidence & skill proposals in `app/extraction/`; cross-cutting API/config/DB/ID/privacy/JWT utilities in `app/shared/` (`security.py` path is pinned by architecture checks); offline evaluation & smoke CLIs in `app/evaluation/`; Alembic in `ai-service/migrations/` |

Generated artifacts (`target/`, `build/`, `.pytest_cache/`) stay untracked; run AI pytest with `-p no:cacheprovider` on Windows to avoid leftover `pytest-cache-files-*` directories.

## Boundary rules

1. Each business entity has one positive signed BIGINT identity, assigned by its owning database. HTTP v2, JWT subjects and v2 event payloads carry decimal ID strings so JavaScript preserves all 64 bits. IDs are scoped by service and entity type; CV version 1 and JD version 1 are distinct resources. UUIDs remain for technical event, correlation, evidence and lease identifiers. There is no second `public_id` on business tables.
2. Auth, Core and AI use separate database users, migrations and databases.
3. No cross-database foreign keys, joins or generated persistence models.
4. HTTP and event boundaries use versioned artifacts under `contracts/`.
5. JWT consumers validate signature, issuer, expiry and audience.
   Auth signing keys are persistent PEM secrets mounted read-only; they are never generated per process start.
6. `X-Correlation-Id` is a UUID generated or normalized at the Gateway and propagated downstream.
7. Async messages contain identifiers, versions and private object references—not raw CV/JD, PII or tokens.
8. Auth/Core domain code is framework-free. Only persistence adapters import generated jOOQ records.
9. AI domain/application code does not import FastAPI, SQLAlchemy or Pydantic.
10. Database state and outbox are committed together when event-producing use cases are implemented.
11. Base Compose exposes only Web and Gateway. Infrastructure debug ports belong in `compose.dev.yaml`.

Taxonomy skill allocation is serialized by the catalog-head lock and respects
the archived AI skill mappings, including historical claims absent from the
current catalog. Canonical skill IDs use the lower positive BIGINT range;
transient job-local claim IDs use the upper half so they cannot alias catalog IDs.

## Kafka conventions

1. Kafka is the asynchronous event backbone; services do not communicate through broker-specific queues or exchanges.
2. Topics are versioned event streams with lowercase dot-separated names, for example `cv.uploaded.v2`. The v1 contracts remain historical artifacts; v1 UUID messages must be drained before the coordinated identity upgrade.
3. Producers wrap event payloads with `contracts/schemas/event-envelope-v2.schema.json`. The Kafka record key is the decimal aggregate/resource ID, scoped by its topic, to preserve ordering for that resource.
4. Each consuming service uses its own stable consumer group. Instances of the same service share the group for horizontal scaling.
5. Delivery is at-least-once. Consumers persist processed event IDs in their inbox to make handling idempotent.
6. Failed records use bounded retries followed by a dead-letter topic named `<topic>.dlq`; raw CV/JD, PII and tokens must not appear in error metadata.
7. Producers commit business state and outbox records in one database transaction. An outbox relay publishes to Kafka without coupling domain code to Kafka clients.

## External extraction

External CV/JD extraction uses `ExtractionProvider` with provider-neutral
grounding/schema validation in `SourceExtractor` and Groq/Gemini transports.
The worker uses `get_extractor`, which requires document-version consent with
the current notice and reserves durable global/user daily budgets before an
outbound call. Missing consent, unavailable budget, quota or API failure keeps
local parsing and human review. No automatic cross-provider failover is used.
Professional section filtering and contact masking are best effort, not complete
anonymization. Audit stores metadata only. Diagnostic commands use synthetic
data and direct transports; they are outside the worker budget path.
Groq is the current default provider selection; provider enablement remains off
by default and the model is configurable for later comparison. No live provider
quality claim follows from mock transport tests.

## Privacy and review invariants

Application submission locks the active CV before reading its snapshot, using
the same parent-first order as erasure. Erasure preserves lifecycle ordering
across clock differences. AI persistence normalizes domain timestamps to UTC
and preserves legacy SQLite wall-time storage.

Deferred taxonomy names and aliases remain reserved. Proposals under deferred
parents preserve manual job review. Core kind and parent remain immutable.
AI validates active targets, aliases and hierarchy or supersession cycles.
RELATED edges may form cycles. Review mutations require a reason.

## Verification

See [README.md](README.md#kiểm-thử) for current checks. Historical run results
are kept separately in the local handoff file `docs/verification-history.md`.

Run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/validate-architecture.ps1
.\auth-service\mvnw.cmd -f pom.xml -DskipTests package
```

The root Maven reactor builds Auth, Gateway and Core. AI and Web remain separate language build units.
