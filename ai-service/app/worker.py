from __future__ import annotations

from app.shared.identities import parse_id
import asyncio
import hashlib
import json
import logging
from datetime import UTC, datetime
from uuid import UUID, uuid4

from aiokafka import AIOKafkaConsumer, AIOKafkaProducer
from minio import Minio
from sqlalchemy import create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from app.cv.parser import parse_pdf
from app.outbox import enqueue
from app.cv.repository import ParsedCvRevisionRepository
from app.jd.repository import ParsedJdRevisionRepository
from app.jd.parser import parse_jd
from app.matching.algorithm import ALGORITHM_VERSION, MatchResult, compute_match
from app.matching.repository import MatchingResultRepository, _input_unavailable
from app.matching.semantic import HYBRID_VERSION, HybridComparison, apply_hybrid_match, compare_hybrid
from app.matching.shadow import register_job_domain, supported_job, save_comparison, MatchingShadowResult
from app.taxonomy.normalizer import taxonomy_version, use_taxonomy
from app.taxonomy.catalog import SkillCatalogRecord, snapshot as taxonomy_snapshot
from app.taxonomy.occurrences import record_cv_revision, record_jd_revision
from app.shared.api import ApiContractError
from app.shared.config import get_settings
from app.extraction.policy import get_extractor
from app.extraction.contracts import ExtractionContext
from app.shared.processing_errors import ProcessingFailure, storage_failure
from app.shared.privacy import lock_resource, erased, process_privacy_event
from app.task.domain import TaskState, TaskType
from app.task.persistence import SqlAlchemyProcessingTaskRepository, StaleProcessingGenerationError


LOGGER = logging.getLogger(__name__)


async def _catalog_parse(factory, parser, *args, **kwargs):
    with factory() as session:
        catalog = taxonomy_snapshot(session)
    with use_taxonomy(catalog):
        return await asyncio.to_thread(parser, *args, **kwargs)


def _input_taxonomy(cv: dict, jd: dict) -> str:
    return jd.get("document", {}).get("taxonomyVersion", "1.0.0")


def _compute_match_with_catalog(session, cv_payload: dict, jd_payload: dict, as_of_month: str):
    if session.get(SkillCatalogRecord, 1) is not None:
        with use_taxonomy(taxonomy_snapshot(session)):
            return compute_match(cv_payload, jd_payload, as_of_month=as_of_month), taxonomy_version()
    return compute_match(cv_payload, jd_payload, as_of_month=as_of_month), _input_taxonomy(cv_payload, jd_payload)


async def _resolve_hybrid_for_worker(cv_payload: dict, jd_payload: dict, computed: MatchResult, settings) -> tuple[MatchResult, str, HybridComparison | None]:
    if getattr(settings, "matching_mode", "baseline") != "hybrid" or computed.status != "COMPLETED":
        return computed, ALGORITHM_VERSION, None
    comparison = await asyncio.to_thread(
        compare_hybrid,
        cv_payload,
        jd_payload,
        computed.final_score,
        cache_directory=getattr(settings, "semantic_cache_directory", None),
        max_chars=getattr(settings, "semantic_max_input_chars", 20000),
        active_status="HYBRID",
    )
    final_match, algo_version = apply_hybrid_match(computed, comparison)
    return final_match, algo_version, comparison


async def _save_shadow(session, result, settings):
    if getattr(settings, "matching_mode", "baseline") != "shadow" or result.status == "INSUFFICIENT_DATA":
        return
    if session.get(MatchingShadowResult, result.id) is not None:
        return
    cv = ParsedCvRevisionRepository(session).find_confirmed(result.cv_version_id)
    jd = ParsedJdRevisionRepository(session).find_confirmed(result.job_version_id)
    if cv is None or jd is None:
        return
    comparison = await asyncio.to_thread(compare_hybrid, cv.payload, jd.payload, result.final_score,
                         cache_directory=getattr(settings, "semantic_cache_directory", None),
                         max_chars=getattr(settings, "semantic_max_input_chars", 20000))
    save_comparison(session, result, comparison)


def _decode_envelope(value: bytes) -> dict:
    if not isinstance(value, bytes):
        raise ValueError("Kafka message must contain bytes")
    try:
        decoded = value.decode("utf-8")
    except UnicodeDecodeError as exception:
        raise ValueError("Kafka message is not valid UTF-8") from exception
    try:
        envelope = json.loads(decoded)
    except json.JSONDecodeError as exception:
        raise ValueError("Kafka message is not valid JSON") from exception
    if not isinstance(envelope, dict):
        raise ValueError("Kafka envelope must be a JSON object")
    if not isinstance(envelope.get("eventType"), str) or not envelope["eventType"].strip():
        raise ValueError("Kafka envelope eventType is required")
    if not isinstance(envelope.get("payload"), dict):
        raise ValueError("Kafka envelope payload must be an object")
    return envelope


def _invalid_message_event(message, exception: Exception) -> dict:
    raw = message.value if isinstance(message.value, bytes) else b""
    return {
        "eventId": str(uuid4()),
        "eventType": "ai.processing.dead-lettered.v2",
        "schemaVersion": 2,
        "correlationId": None,
        "occurredAt": datetime.now(UTC).isoformat(),
        "payload": {
            "sourceTopic": message.topic,
            "sourcePartition": message.partition,
            "sourceOffset": message.offset,
            "attempts": 1,
            "errorType": type(exception).__name__,
            "errorCode": "INVALID_EVENT_ENVELOPE",
            "rawSha256": hashlib.sha256(raw).hexdigest(),
            "rawSize": len(raw),
        },
    }


def _dead_letter_event(envelope: dict, message, exception: Exception, attempts: int) -> dict:
    event: dict = {
        "eventId": str(uuid4()),
        "eventType": "ai.processing.dead-lettered.v2",
        "schemaVersion": 2,
        "correlationId": envelope.get("correlationId"),
        "occurredAt": datetime.now(UTC).isoformat(),
        "payload": {
            "sourceTopic": message.topic,
            "sourcePartition": message.partition,
            "sourceOffset": message.offset,
            "attempts": attempts,
            "errorType": type(exception).__name__,
            "originalEnvelope": envelope,
        },
    }
    if isinstance(exception, ProcessingFailure):
        event["payload"]["errorCode"] = exception.code
    return event


def _object_parts(object_ref: str) -> tuple[str, str]:
    bucket, separator, key = object_ref.partition("/")
    if not separator or not bucket or not key:
        raise ValueError("invalid private object reference")
    return bucket, key


_MAX_SOURCE_BYTES = 10 * 1024 * 1024


def _read_object(storage: Minio, object_ref: str) -> bytes:
    try:
        bucket, key = _object_parts(object_ref)
    except (ValueError, AttributeError) as exc:
        raise ProcessingFailure("SOURCE_OBJECT_REF_INVALID") from exc
    try:
        response = storage.get_object(bucket, key)
        try:
            data = response.read(_MAX_SOURCE_BYTES + 1)
            if isinstance(data, (bytes, bytearray)) and len(data) > _MAX_SOURCE_BYTES:
                raise ProcessingFailure("SOURCE_OBJECT_TOO_LARGE")
            return data
        finally:
            try:
                response.close()
            finally:
                response.release_conn()
    except ProcessingFailure:
        raise
    except Exception as exc:
        raise storage_failure(exc) from exc


def _processing_event(envelope: dict, task_id: int, status: str, source_hash: str,
                      cv_id: int, cv_version_id: int, failure_code: str | None) -> dict:
    return {
        "eventId": str(uuid4()),
        "eventType": "cv.processing.updated.v2",
        "schemaVersion": 2,
        "correlationId": envelope["correlationId"],
        "idempotencyKey": f"cv.processing.updated.v2:{cv_version_id}:{_cv_generation(envelope)}:{status}",
        "occurredAt": datetime.now(UTC).isoformat(),
        "payload": {
            "cvId": str(cv_id),
            "cvVersionId": str(cv_version_id),
            "processingTaskId": str(task_id),
            "sourceHash": source_hash,
            "status": status,
            "failureCode": failure_code,
            "processingGeneration": _cv_generation(envelope),
        },
    }


def _cv_generation(envelope: dict) -> int:
    generation = envelope.get("payload", {}).get("processingGeneration", 0)
    if isinstance(generation, bool) or not isinstance(generation, int) or not 0 <= generation <= 2**63 - 1:
        raise ValueError("Invalid CV processing generation")
    return generation


async def run() -> None:
    settings = get_settings()
    consumer = AIOKafkaConsumer(
        settings.kafka_cv_uploaded_topic,
        settings.kafka_job_submitted_topic,
        settings.kafka_application_submitted_topic,
        settings.kafka_cv_confirmed_topic,
        settings.kafka_job_confirmed_topic,
        bootstrap_servers=settings.kafka_bootstrap_servers,
        group_id=settings.kafka_consumer_group,
        enable_auto_commit=False,
        auto_offset_reset="earliest",
    )
    producer = AIOKafkaProducer(
        bootstrap_servers=settings.kafka_bootstrap_servers,
        value_serializer=lambda value: json.dumps(value, separators=(",", ":")).encode("utf-8"),
    )
    storage = Minio(
        settings.storage_endpoint.removeprefix("http://").removeprefix("https://"),
        access_key=settings.storage_access_key,
        secret_key=settings.storage_secret_key,
        secure=settings.storage_secure,
    )
    factory = sessionmaker(bind=create_engine(settings.db_url, pool_pre_ping=True), expire_on_commit=False)

    await consumer.start()
    await producer.start()
    try:
        async for message in consumer:
            await _handle_message(message, consumer, factory, storage, producer, settings)
    finally:
        await producer.stop()
        await consumer.stop()


async def _handle_message(message, consumer, factory, storage, producer, settings) -> None:
    try:
        envelope = _decode_envelope(message.value)
    except ValueError as exc:
        dead_letter = _invalid_message_event(message, exc)
        await producer.send_and_wait(
            settings.kafka_dead_letter_topic,
            key=f"{message.topic}:{message.partition}:{message.offset}".encode("utf-8"),
            value=dead_letter,
        )
        await consumer.commit()
        LOGGER.error(
            "Invalid AI event moved to DLQ topic=%s source_topic=%s partition=%s offset=%s",
            settings.kafka_dead_letter_topic, message.topic, message.partition, message.offset,
        )
        return
    if envelope.get("eventType") in ("cv.deleted.v2", "application.cv-access.revoked.v2"):
        # Privacy commands must survive transient DB errors; malformed payloads go to DLQ
        # instead of wedging the Kafka partition indefinitely.
        while True:
            try:
                await asyncio.to_thread(process_privacy_event, envelope, factory)
            except (KeyError, ValueError, TypeError, ApiContractError) as exc:
                LOGGER.error("Invalid privacy event moved to DLQ error_type=%s", type(exc).__name__)
                dead_letter = _dead_letter_event(envelope, message, exc, 1)
                await producer.send_and_wait(
                    settings.kafka_dead_letter_topic,
                    key=str(envelope.get("eventId", "unknown")).encode("utf-8"),
                    value=dead_letter,
                )
                await consumer.commit()
                return
            except (SQLAlchemyError, OSError, TimeoutError) as exc:
                LOGGER.error("Privacy event retry error_type=%s", type(exc).__name__)
                await asyncio.sleep(min(30, settings.kafka_retry_backoff_seconds))
            except Exception as exc:
                LOGGER.error("Privacy event retry error_type=%s", type(exc).__name__)
                await asyncio.sleep(min(30, settings.kafka_retry_backoff_seconds))
            else:
                await consumer.commit()
                return
    for attempt in range(1, settings.kafka_max_processing_attempts + 1):
        final_attempt = attempt == settings.kafka_max_processing_attempts
        try:
            if envelope.get("eventType") == "cv.uploaded.v2":
                await _process_one(envelope, factory, storage, producer, settings,
                                   final_attempt=final_attempt)
            elif envelope.get("eventType") == "job.version.submitted.v2":
                await _process_job(envelope, factory, storage, producer, settings,
                                   final_attempt=final_attempt)
            elif envelope.get("eventType") == "application.submitted.v2":
                await _process_application(envelope, factory, producer, settings)
            elif envelope.get("eventType") == "cv.confirmed.v2":
                await _retry_waiting_matches(
                    envelope, factory, producer, settings,
                    cv_version_id=parse_id(envelope["payload"]["cvVersionId"]),
                )
            elif envelope.get("eventType") == "job.confirmed.v2":
                await _retry_waiting_matches(
                    envelope, factory, producer, settings,
                    job_version_id=parse_id(envelope["payload"]["jobVersionId"]),
                )
        except Exception as exc:
            # Do not log event contents: events can contain private object references.
            LOGGER.error("AI event processing failed attempt=%s/%s error_type=%s",
                         attempt, settings.kafka_max_processing_attempts, type(exc).__name__)
            if final_attempt:
                dead_letter = _dead_letter_event(envelope, message, exc, attempt)
                await producer.send_and_wait(settings.kafka_dead_letter_topic,
                                             key=str(envelope.get("eventId", "unknown")).encode("utf-8"),
                                             value=dead_letter)
                await consumer.commit()
                LOGGER.error("AI event moved to DLQ topic=%s source_topic=%s partition=%s offset=%s",
                             settings.kafka_dead_letter_topic, message.topic,
                             message.partition, message.offset)
                return
            await asyncio.sleep(settings.kafka_retry_backoff_seconds * attempt)
        else:
            # An acknowledgement failure must not spend processing retries or send
            # an already-completed event to DLQ. Kafka will redeliver it on restart.
            await consumer.commit()
            return


async def _process_one(envelope: dict, factory, storage: Minio,
                       producer: AIOKafkaProducer, settings, *, final_attempt: bool = True) -> None:
    if envelope.get("eventType") != "cv.uploaded.v2":
        return
    payload = envelope.get("payload", {})
    cv_id = parse_id(payload["cvId"])
    cv_version_id = parse_id(payload["cvVersionId"])
    owner_user_id = parse_id(payload["candidateUserId"])
    object_ref = payload["objectRef"]
    source_hash = payload["sourceHash"]
    generation = _cv_generation(envelope)

    with factory() as session:
        lock_resource(session, "CV", cv_version_id)
        if erased(session, "CV", cv_version_id):
            return
        tasks = SqlAlchemyProcessingTaskRepository(session)
        revisions = ParsedCvRevisionRepository(session)
        retry_failure = None
        existing = tasks.find_by_resource_id(cv_version_id)
        if existing and existing.processing_generation > generation:
            return
        if existing and existing.state is TaskState.COMPLETED:
            task = tasks.start_cv(cv_version_id, owner_user_id, object_ref, source_hash, generation)
            status = "PARSED"
            failure_code = None
            revision = revisions.find_owned(cv_version_id, owner_user_id)
            if revision is not None:
                record_cv_revision(session, revision, correlation_id=UUID(envelope["correlationId"]))
        else:
            task = tasks.start_cv(cv_version_id, owner_user_id, object_ref, source_hash, generation)
            session.commit()
            stage = "storage"
            try:
                raw_document = await asyncio.to_thread(_read_object, storage, object_ref)
                if hashlib.sha256(raw_document).hexdigest() != source_hash:
                    raise ProcessingFailure("CV_SOURCE_HASH_MISMATCH")
                stage = "parser"
                parsed = await _catalog_parse(factory,
                    parse_pdf,
                    str(cv_version_id), source_hash, raw_document,
                    ocr_enabled=settings.ocr_enabled,
                    ocr_max_pages=settings.ocr_max_pages,
                    ocr_timeout_seconds=settings.ocr_timeout_seconds,
                    enricher=get_extractor(settings, kind="cv", session_factory=factory, context=ExtractionContext(
                        owner_user_id, cv_version_id, source_hash,
                        payload.get("externalAiConsent") is True, payload.get("externalAiPolicyVersion"),
                    )),
                )
            except Exception as exc:
                lock_resource(session, "CV", cv_version_id)
                if erased(session, "CV", cv_version_id):
                    return
                latest_task = tasks.find_by_resource_id(cv_version_id)
                if latest_task and latest_task.processing_generation > generation:
                    return
                LOGGER.error("CV processing failed stage=%s error_type=%s", stage, type(exc).__name__)
                try:
                    if isinstance(exc, ProcessingFailure) and exc.retryable and not final_attempt:
                        tasks.retry(task.id, expected_generation=generation)
                        session.commit()
                        raise
                    failure_code = exc.code if isinstance(exc, ProcessingFailure) else "CV_PDF_PARSE_FAILED"
                    task = tasks.fail(task.id, failure_code, expected_generation=generation)
                except StaleProcessingGenerationError:
                    return
                status = "FAILED"
                if isinstance(exc, ProcessingFailure) and exc.retryable:
                    retry_failure = exc
            else:
                lock_resource(session, "CV", cv_version_id)
                if erased(session, "CV", cv_version_id):
                    return
                latest_task = tasks.find_by_resource_id(cv_version_id)
                if latest_task and latest_task.processing_generation > generation:
                    return
                # Persistence errors must roll back and reach Kafka retries; they
                # are not evidence that the uploaded PDF is invalid.
                try:
                    task = tasks.complete(task.id, parsed, expected_generation=generation)
                except StaleProcessingGenerationError:
                    return
                revision = revisions.create(cv_version_id, owner_user_id, source_hash, parsed)
                record_cv_revision(session, revision, correlation_id=UUID(envelope["correlationId"]))
                status, failure_code = "PARSED", None
        event = _processing_event(envelope, task.id, status, source_hash,
                                  cv_id, cv_version_id, failure_code)
        enqueue(session, settings.kafka_cv_processing_updated_topic, str(cv_id), event)
        session.commit()
        if retry_failure is not None:
            raise retry_failure


def _job_processing_event(envelope: dict, task_id: int, status: str, source_hash: str,
                          job_id: int, job_version_id: int, failure_code: str | None) -> dict:
    return {
        "eventId": str(uuid4()),
        "eventType": "job.processing.updated.v2",
        "schemaVersion": 2,
        "correlationId": envelope["correlationId"],
        "idempotencyKey": f"job.processing.updated.v2:{job_version_id}:{status}",
        "occurredAt": datetime.now(UTC).isoformat(),
        "payload": {
            "jobId": str(job_id), "jobVersionId": str(job_version_id),
            "processingTaskId": str(task_id), "sourceHash": source_hash,
            "status": status, "failureCode": failure_code,
        },
    }


async def _process_job(envelope: dict, factory, storage: Minio,
                       producer: AIOKafkaProducer, settings, *, final_attempt: bool = True) -> None:
    payload = envelope.get("payload", {})
    job_id = parse_id(payload["jobId"])
    job_version_id = parse_id(payload["jobVersionId"])
    owner_user_id = parse_id(payload["recruiterUserId"])
    object_ref = payload["objectRef"]
    source_hash = payload["sourceHash"]

    with factory() as session:
        lock_resource(session, "JD", job_version_id)
        if erased(session, "JD", job_version_id):
            return
        register_job_domain(session, job_version_id, payload.get("matchingDomain", "IT"))
        session.commit()
        if not supported_job(session, job_version_id):
            return
    with factory() as session:
        lock_resource(session, "JD", job_version_id)
        if erased(session, "JD", job_version_id):
            return
        tasks = SqlAlchemyProcessingTaskRepository(session)
        revisions = ParsedJdRevisionRepository(session)
        retry_failure = None
        existing = tasks.find_by_resource_id(job_version_id, TaskType.PARSE_JD)
        if existing and existing.state is TaskState.COMPLETED:
            task = existing
            status, failure_code = "PARSED", None
            revision = revisions.find_owned(job_version_id, owner_user_id)
            if revision is not None:
                record_jd_revision(session, revision, correlation_id=UUID(envelope["correlationId"]))
        else:
            task = tasks.start_jd(job_version_id, owner_user_id, object_ref, source_hash)
            session.commit()
            try:
                raw_snapshot = await asyncio.to_thread(_read_object, storage, object_ref)
                snapshot = json.loads(raw_snapshot)
                if not isinstance(snapshot, dict) or any(
                    not isinstance(snapshot.get(field), str)
                    for field in ("title", "description", "requirementsText", "sourceHash")
                ):
                    raise ProcessingFailure("JD_SOURCE_INVALID")
                if snapshot.get("sourceHash") != source_hash:
                    raise ProcessingFailure("JD_SOURCE_HASH_MISMATCH")
                parsed = await _catalog_parse(factory, parse_jd, str(job_version_id), source_hash, snapshot["title"],
                                  snapshot["description"], snapshot["requirementsText"],
                                  enricher=get_extractor(settings, kind="jd", session_factory=factory, context=ExtractionContext(
                                      owner_user_id, job_version_id, source_hash,
                                      payload.get("externalAiConsent") is True, payload.get("externalAiPolicyVersion"),
                                  )))
            except Exception as exc:
                lock_resource(session, "JD", job_version_id)
                if erased(session, "JD", job_version_id):
                    return
                LOGGER.error("JD processing failed error_type=%s", type(exc).__name__)
                if isinstance(exc, ProcessingFailure) and exc.retryable and not final_attempt:
                    tasks.retry(task.id)
                    session.commit()
                    raise
                failure_code = exc.code if isinstance(exc, ProcessingFailure) else "JD_PARSE_FAILED"
                task = tasks.fail(task.id, failure_code)
                status = "FAILED"
                if isinstance(exc, ProcessingFailure) and exc.retryable:
                    retry_failure = exc
            else:
                lock_resource(session, "JD", job_version_id)
                if erased(session, "JD", job_version_id):
                    return
                task = tasks.complete(task.id, parsed)
                revision = revisions.upsert(job_id, job_version_id, owner_user_id, source_hash, parsed)
                record_jd_revision(session, revision, correlation_id=UUID(envelope["correlationId"]))
                status, failure_code = "PARSED", None
        event = _job_processing_event(envelope, task.id, status, source_hash,
                                      job_id, job_version_id, failure_code)
        enqueue(session, settings.kafka_job_processing_updated_topic, str(job_id), event)
        session.commit()
        if retry_failure is not None:
            raise retry_failure


def _matching_event(envelope: dict, result, application_id: int,
                    cv_version_id: int, job_version_id: int) -> dict:
    payload: dict[str, object] = {
        "applicationId": str(application_id),
        "cvVersionId": str(cv_version_id),
        "jobVersionId": str(job_version_id),
        "matchingResultId": str(result.id),
        "status": result.status,
        "finalScore": result.final_score,
        "qualityFlags": result.quality_flags,
        "components": result.components,
        "claims": result.claims,
        "algorithmVersion": result.algorithm_version,
        "taxonomyVersion": result.taxonomy_version,
        "resultGeneration": getattr(result, "result_generation", None),
        "supersedesMatchingResultId": (
            str(result.supersedes_matching_result_id) if getattr(result, "supersedes_matching_result_id", None) else None
        ),
        "inputRevisions": {
            "cv": str(result.cv_revision_id) if getattr(result, "cv_revision_id", None) else None,
            "jd": str(result.jd_revision_id) if getattr(result, "jd_revision_id", None) else None,
            "asOfMonth": getattr(result, "as_of_month", None),
            "taxonomyVersions": getattr(result, "input_taxonomy_versions", None),
        },
    }
    if getattr(result, "penalty", None) is not None:
        payload["penalty"] = float(result.penalty)
    if getattr(result, "penalty_version", None) is not None:
        payload["penaltyVersion"] = result.penalty_version
    if getattr(result, "confidence", None) is not None:
        payload["confidence"] = float(result.confidence)
    return {
        "eventId": str(uuid4()),
        "eventType": "matching.completed.v2",
        "schemaVersion": 2,
        "correlationId": envelope["correlationId"],
        "idempotencyKey": (
            f"matching.completed.v2:{application_id}:"
            f"{result.algorithm_version}:{result.taxonomy_version}:{result.id}"
        ),
        "occurredAt": datetime.now(UTC).isoformat(),
        "payload": payload,
    }


async def _process_application(envelope: dict, factory,
                               producer: AIOKafkaProducer, settings) -> None:
    payload = envelope.get("payload", {})
    application_id = parse_id(payload["applicationId"])
    if payload.get("matchingDomain", "IT") != "IT":
        return
    cv_version_id = parse_id(payload["cvVersionId"])
    job_version_id = parse_id(payload["jobVersionId"])
    with factory() as session:
        lock_resource(session, "CV", cv_version_id)
        lock_resource(session, "APPLICATION", application_id)
        if erased(session, "CV", cv_version_id) or erased(session, "APPLICATION", application_id):
            return
        if not supported_job(session, job_version_id):
            return
        results = MatchingResultRepository(session)
        expected_algorithm = HYBRID_VERSION if getattr(settings, "matching_mode", "baseline") == "hybrid" else ALGORITHM_VERSION
        existing = results.find_latest(application_id)
        if existing and not _input_unavailable(existing.status, existing.quality_flags) \
                and existing.cv_version_id == cv_version_id \
                and existing.job_version_id == job_version_id \
                and existing.algorithm_version == expected_algorithm:
            result = existing
        else:
            cv_revision = ParsedCvRevisionRepository(session).find_confirmed(cv_version_id)
            jd_revision = ParsedJdRevisionRepository(session).find_confirmed(job_version_id)
            if cv_revision is None or jd_revision is None:
                result = results.save(
                    application_id, cv_version_id, job_version_id,
                    "INSUFFICIENT_DATA", 0.0, ["INPUT_REVISION_UNAVAILABLE"], [], [],
                )
            else:
                as_of_month = datetime.now(UTC).strftime("%Y-%m")
                computed, _resolved_taxonomy = _compute_match_with_catalog(
                    session, cv_revision.payload, jd_revision.payload, as_of_month
                )
                computed, algo_version, hybrid_comparison = await _resolve_hybrid_for_worker(
                    cv_revision.payload, jd_revision.payload, computed, settings
                )
                result = results.save(
                    application_id, cv_version_id, job_version_id,
                    computed.status, computed.final_score, computed.quality_flags,
                    computed.components, computed.claims,
                    cv_revision_id=cv_revision.id, jd_revision_id=jd_revision.id,
                    as_of_month=as_of_month,
                    input_taxonomy_version=_input_taxonomy(cv_revision.payload, jd_revision.payload),
                    input_taxonomy_versions={"cv": cv_revision.payload.get("document", {}).get("taxonomyVersion", "1.0.0"),
                                             "jd": jd_revision.payload.get("document", {}).get("taxonomyVersion", "1.0.0")},
                    penalty=computed.penalty, penalty_version=computed.penalty_version,
                    confidence=computed.confidence,
                    algorithm_version=algo_version,
                )
                if hybrid_comparison is not None:
                    save_comparison(session, result, hybrid_comparison)
        await _save_shadow(session, result, settings)
        event = _matching_event(envelope, result, application_id, cv_version_id, job_version_id)
        enqueue(session, settings.kafka_matching_completed_topic, str(application_id), event)
        session.commit()


async def _retry_waiting_matches(envelope: dict, factory,
                                 producer: AIOKafkaProducer, settings, *,
                                 cv_version_id: int | None = None,
                                 job_version_id: int | None = None) -> None:
    with factory() as session:
        results = MatchingResultRepository(session)
        waiting = results.find_input_unavailable(
            cv_version_id=cv_version_id, job_version_id=job_version_id,
        )

    for prior in waiting:
        with factory() as session:
            lock_resource(session, "CV", prior.cv_version_id)
            lock_resource(session, "APPLICATION", prior.application_id)
            if erased(session, "CV", prior.cv_version_id) or erased(session, "APPLICATION", prior.application_id):
                continue
            results = MatchingResultRepository(session)
            latest = results.find_latest(prior.application_id)
            if latest is None or not _input_unavailable(latest.status, latest.quality_flags):
                continue
            if not supported_job(session, prior.job_version_id):
                continue
            cv_revision = ParsedCvRevisionRepository(session).find_confirmed(prior.cv_version_id)
            jd_revision = ParsedJdRevisionRepository(session).find_confirmed(prior.job_version_id)
            if cv_revision is None or jd_revision is None:
                continue
            as_of_month = datetime.now(UTC).strftime("%Y-%m")
            computed, _resolved_taxonomy = _compute_match_with_catalog(
                session, cv_revision.payload, jd_revision.payload, as_of_month
            )
            computed, algo_version, hybrid_comparison = await _resolve_hybrid_for_worker(
                cv_revision.payload, jd_revision.payload, computed, settings
            )
            result = results.save(
                prior.application_id, prior.cv_version_id, prior.job_version_id,
                computed.status, computed.final_score, computed.quality_flags,
                computed.components, computed.claims,
                cv_revision_id=cv_revision.id, jd_revision_id=jd_revision.id,
                as_of_month=as_of_month,
                input_taxonomy_version=_input_taxonomy(cv_revision.payload, jd_revision.payload),
                input_taxonomy_versions={"cv": cv_revision.payload.get("document", {}).get("taxonomyVersion", "1.0.0"),
                                         "jd": jd_revision.payload.get("document", {}).get("taxonomyVersion", "1.0.0")},
                penalty=computed.penalty, penalty_version=computed.penalty_version,
                confidence=computed.confidence,
                algorithm_version=algo_version,
            )
            if hybrid_comparison is not None:
                save_comparison(session, result, hybrid_comparison)
            await _save_shadow(session, result, settings)
            event = _matching_event(
                envelope, result, prior.application_id,
                prior.cv_version_id, prior.job_version_id,
            )
            enqueue(session, settings.kafka_matching_completed_topic, str(prior.application_id), event)
            session.commit()


if __name__ == "__main__":
    asyncio.run(run())
