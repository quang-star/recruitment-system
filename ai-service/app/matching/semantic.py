"""Hybrid candidate evaluation. Baseline remains the published hiring score until human evaluation."""
from collections import OrderedDict
from dataclasses import dataclass
from hashlib import sha256
from threading import Lock
from functools import lru_cache
import math
from pathlib import Path
from typing import Any, Protocol, TypeVar

from app.evaluation.semantic import (MODEL_ID, MODEL_REVISION, SEMANTIC_VERSION, SEMANTIC_WEIGHT, HYBRID_VERSION,
                                    cv_text, jd_text, embed_documents, blend, load_embedding_model)
from app.matching.algorithm import ALGORITHM_VERSION, MatchResult

_K = TypeVar("_K")


class EmbeddingProvider(Protocol):
    def embed(self, texts: list[str]) -> list[list[float] | None]: ...


class LocalMiniLmProvider:
    def __init__(self, cache_directory: str):
        # Lazy optional dependencies; local-only and a pinned revision prevent runtime downloads.
        self.model = load_embedding_model(Path(cache_directory), local_only=True)
        self._jobs: OrderedDict[bytes, list[float]] = OrderedDict()
        self._lock = Lock()

    def embed(self, texts: list[str]) -> list[list[float] | None]:
        vectors, _ = embed_documents(self.model, texts)
        return [vector.tolist() if vector is not None else None for vector in vectors]

    def embed_recommendations(self, cv: str, jobs: list[str]) -> list[list[float] | None]:
        # Only reuse job vectors within this model instance. Never cache CVs or rankings.
        keys = [sha256(text.encode()).digest() for text in jobs]
        with self._lock:
            missing = {key: text for key, text in zip(keys, jobs) if key not in self._jobs}
            vectors = self.embed([cv, *missing.values()])
            fresh = dict(zip(missing, vectors[1:], strict=True))
            result = [vectors[0]]
            for key in keys:
                vector = fresh.get(key) if key in fresh else self._jobs[key]
                result.append(vector)
                if vector is not None:
                    self._jobs[key] = vector
                    self._jobs.move_to_end(key)
            while len(self._jobs) > 512:
                self._jobs.popitem(last=False)
            return result


_load_lock = Lock()


def local_provider(cache_directory: str) -> EmbeddingProvider:
    # lru_cache alone can construct multiple models on simultaneous cold requests.
    with _load_lock:
        return _cached_provider(cache_directory)


@lru_cache(maxsize=1)
def _cached_provider(cache_directory: str) -> EmbeddingProvider:
    return LocalMiniLmProvider(cache_directory)


@dataclass(frozen=True, slots=True)
class HybridComparison:
    baseline_score: float
    semantic_score: float | None
    hybrid_score: float
    status: str
    fallback_code: str | None
    algorithm_version: str = HYBRID_VERSION
    model_id: str = MODEL_ID
    model_revision: str = MODEL_REVISION
    semantic_weight: float = SEMANTIC_WEIGHT


def _cosine(left: list[float], right: list[float]) -> float:
    if not left or len(left) != len(right) or any(not math.isfinite(v) for v in left + right):
        raise ValueError("Invalid embedding")
    a = math.sqrt(sum(v * v for v in left))
    b = math.sqrt(sum(v * v for v in right))
    if a == 0 or b == 0:
        raise ValueError("Zero embedding")
    return round(max(0., min(1., sum(x * y for x, y in zip(left, right)) / a / b)) * 100, 2)


def compare_hybrid(cv: dict, jd: dict, baseline: float, *, provider: EmbeddingProvider | None = None,
                   cache_directory: str | None = None, max_chars: int = 20000,
                   active_status: str = "SHADOW") -> HybridComparison:
    blend(baseline, None)  # Validate caller score independently of model failures.
    texts = [cv_text(cv), jd_text(jd)]
    if any(not value.strip() for value in texts):
        return HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_TEXT_UNAVAILABLE")
    if any(len(value) > max_chars for value in texts):
        return HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_INPUT_LIMIT")
    if provider is None:
        if not cache_directory:
            return HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_MODEL_UNAVAILABLE")
        try:
            provider = local_provider(cache_directory)
        except Exception:
            return HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_MODEL_UNAVAILABLE")
    try:
        vectors = provider.embed(texts)
        if len(vectors) != 2 or vectors[0] is None or vectors[1] is None:
            raise ValueError("Missing embedding")
        semantic = _cosine(vectors[0], vectors[1])
    except Exception:
        return HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_EMBEDDING_FAILED")
    return HybridComparison(baseline, semantic, blend(baseline, semantic), active_status, None)


def compare_hybrid_batch(cv: dict, jds_by_key: dict[_K, dict], baselines_by_key: dict[_K, float], *,
                         provider: EmbeddingProvider | None = None, cache_directory: str | None = None,
                         max_chars: int = 20000, active_status: str = "SHADOW") -> dict[_K, HybridComparison]:
    for score in baselines_by_key.values():
        blend(score, None)
    if not jds_by_key:
        return {}

    cv_str = cv_text(cv)
    if not cv_str.strip():
        return {
            key: HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                  "BASELINE_ONLY", "SEMANTIC_TEXT_UNAVAILABLE")
            for key in jds_by_key
        }
    if len(cv_str) > max_chars:
        return {
            key: HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                  "BASELINE_ONLY", "SEMANTIC_INPUT_LIMIT")
            for key in jds_by_key
        }

    results: dict[_K, HybridComparison] = {}
    valid_keys: list[_K] = []
    jd_texts: dict[_K, str] = {}
    for key, jd in jds_by_key.items():
        jd_str = jd_text(jd)
        if not jd_str.strip():
            results[key] = HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                            "BASELINE_ONLY", "SEMANTIC_TEXT_UNAVAILABLE")
        elif len(jd_str) > max_chars:
            results[key] = HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                            "BASELINE_ONLY", "SEMANTIC_INPUT_LIMIT")
        else:
            valid_keys.append(key)
            jd_texts[key] = jd_str

    if not valid_keys:
        return results

    if provider is None:
        if not cache_directory:
            for key in valid_keys:
                results[key] = HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                                "BASELINE_ONLY", "SEMANTIC_MODEL_UNAVAILABLE")
            return results
        try:
            provider = local_provider(cache_directory)
        except Exception:
            for key in valid_keys:
                results[key] = HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                                "BASELINE_ONLY", "SEMANTIC_MODEL_UNAVAILABLE")
            return results

    try:
        jobs = [jd_texts[key] for key in valid_keys]
        if isinstance(provider, LocalMiniLmProvider):
            vectors = provider.embed_recommendations(cv_str, jobs)
        else:
            vectors = provider.embed([cv_str, *jobs])
        if len(vectors) != len(valid_keys) + 1 or vectors[0] is None:
            raise ValueError("Missing embedding")
        cv_vec = vectors[0]
    except Exception:
        for key in valid_keys:
            results[key] = HybridComparison(baselines_by_key[key], None, baselines_by_key[key],
                                            "BASELINE_ONLY", "SEMANTIC_EMBEDDING_FAILED")
        return results

    for index, key in enumerate(valid_keys, start=1):
        jd_vec = vectors[index]
        baseline = baselines_by_key[key]
        if jd_vec is None:
            results[key] = HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_EMBEDDING_FAILED")
            continue
        try:
            semantic = _cosine(cv_vec, jd_vec)
        except Exception:
            results[key] = HybridComparison(baseline, None, baseline, "BASELINE_ONLY", "SEMANTIC_EMBEDDING_FAILED")
            continue
        results[key] = HybridComparison(baseline, semantic, blend(baseline, semantic), active_status, None)

    return results


def apply_hybrid_match(computed: MatchResult, comparison: HybridComparison) -> tuple[MatchResult, str]:
    if computed.status != "COMPLETED" or comparison.semantic_score is None:
        return computed, ALGORITHM_VERSION

    components: list[dict[str, Any]] = [dict(component) for component in computed.components]
    components.append({
        "name": "SEMANTIC_SIMILARITY",
        "weight": round(comparison.semantic_weight * 100),
        "score": round(comparison.semantic_score / 100.0, 4),
        "contribution": round(comparison.semantic_score * comparison.semantic_weight, 2),
        "details": {
            "method": SEMANTIC_VERSION,
            "modelId": comparison.model_id,
            "modelRevision": comparison.model_revision,
            "baselineWeight": round((1 - comparison.semantic_weight) * 100),
            "semanticWeight": round(comparison.semantic_weight * 100),
            "baselineScore": comparison.baseline_score,
            "semanticScore": comparison.semantic_score,
            "hybridScore": comparison.hybrid_score,
        },
    })
    return (
        MatchResult(
            status=computed.status,
            final_score=comparison.hybrid_score,
            quality_flags=list(computed.quality_flags),
            components=components,
            claims=list(computed.claims),
            penalty=computed.penalty,
            penalty_version=computed.penalty_version,
            confidence=computed.confidence,
        ),
        comparison.algorithm_version,
    )
