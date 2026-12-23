from unittest.mock import Mock
import pytest
from app.matching.algorithm import ALGORITHM_VERSION, MatchResult
from app.matching.semantic import (
    HYBRID_VERSION,
    LocalMiniLmProvider,
    MODEL_ID,
    MODEL_REVISION,
    apply_hybrid_match,
    compare_hybrid,
    compare_hybrid_batch,
)

CV = {"skills": [{"raw": "Java", "provenance": "EXTRACTED"}]}
JD = {"title": {"raw": "Backend"}, "requirements": {"requiredSkills": [{"raw": "Java"}]}}


def test_recommendations_cache_only_job_vectors_and_preserve_order(monkeypatch):
    monkeypatch.setattr("app.matching.semantic.load_embedding_model", Mock())
    provider = LocalMiniLmProvider("test")
    encode = Mock(side_effect=[[[1.], [2.], [3.]], [[4.], [5.]], [[6.]]])
    monkeypatch.setattr(provider, "embed", encode)
    assert provider.embed_recommendations("cv", ["a", "b", "a"]) == [[1.], [2.], [3.], [2.]]
    assert provider.embed_recommendations("other", ["b", "a2"]) == [[4.], [3.], [5.]]
    encode.assert_called_with(["other", "a2"])
    assert provider.embed_recommendations("cv", ["b", "a"]) == [[6.], [3.], [2.]]
    encode.assert_called_with(["cv"])


def test_injected_embedding_provider_returns_pinned_comparison_without_changing_baseline():
    provider = Mock()
    provider.embed.return_value = [[1., 0.], [1., 0.]]
    result = compare_hybrid(CV, JD, 60., provider=provider)
    assert result.baseline_score == 60 and result.semantic_score == 100 and result.hybrid_score == 66
    assert result.status == "SHADOW" and result.model_id == MODEL_ID and result.model_revision == MODEL_REVISION
    provider.embed.assert_called_once_with(["Java", "Backend\nJava"])


@pytest.mark.parametrize("vectors", [[[0., 0.], [1., 0.]], [[float("nan")], [1.]], [[1., 0.], [1.]], [None, [1.]]])
def test_bad_embeddings_retain_exact_baseline_with_explicit_reason(vectors):
    provider = Mock()
    provider.embed.return_value = vectors
    result = compare_hybrid(CV, JD, 73.5, provider=provider)
    assert result.hybrid_score == 73.5 and result.semantic_score is None
    assert result.fallback_code == "SEMANTIC_EMBEDDING_FAILED"


def test_missing_model_text_input_limit_and_provider_failure_do_not_block_baseline():
    provider = Mock()
    provider.embed.side_effect = RuntimeError("private model detail")
    assert compare_hybrid(CV, JD, 80, provider=provider).fallback_code == "SEMANTIC_EMBEDDING_FAILED"
    assert compare_hybrid(CV, JD, 80).fallback_code == "SEMANTIC_MODEL_UNAVAILABLE"
    assert compare_hybrid({}, JD, 80, provider=provider).fallback_code == "SEMANTIC_TEXT_UNAVAILABLE"
    assert compare_hybrid(CV, JD, 80, provider=provider, max_chars=2).fallback_code == "SEMANTIC_INPUT_LIMIT"
    with pytest.raises(ValueError):
        compare_hybrid(CV, JD, float("nan"), provider=provider)


def test_apply_hybrid_match_blends_completed_and_preserves_degraded_or_fallback():
    base_completed = MatchResult(
        status="COMPLETED",
        final_score=60.0,
        quality_flags=[],
        components=[{"name": "REQUIRED_SKILLS", "weight": 45, "score": 1.0, "contribution": 45.0, "details": {}}],
        claims=[],
        penalty=0.0,
        confidence=0.9,
    )
    comparison = compare_hybrid(CV, JD, 60.0, provider=Mock(embed=Mock(return_value=[[1.0, 0.0], [1.0, 0.0]])),
                                active_status="HYBRID")
    applied, version = apply_hybrid_match(base_completed, comparison)
    assert version == HYBRID_VERSION
    assert applied.final_score == 66.0
    assert applied.components[-1]["name"] == "SEMANTIC_SIMILARITY"
    assert applied.components[-1]["details"]["baselineWeight"] == 85
    assert applied.components[-1]["details"]["semanticWeight"] == 15

    degraded = MatchResult(status="DEGRADED", final_score=60.0, quality_flags=["NO_REQUIRED_SKILLS"],
                           components=[], claims=[])
    kept_degraded, degraded_ver = apply_hybrid_match(degraded, comparison)
    assert degraded_ver == ALGORITHM_VERSION and kept_degraded.final_score == 60.0

    insufficient = MatchResult(status="INSUFFICIENT_DATA", final_score=0.0, quality_flags=[], components=[], claims=[])
    kept_insuff, insuff_ver = apply_hybrid_match(insufficient, comparison)
    assert insuff_ver == ALGORITHM_VERSION and kept_insuff.final_score == 0.0

    fallback = compare_hybrid(CV, JD, 60.0)
    kept_fallback, fb_ver = apply_hybrid_match(base_completed, fallback)
    assert fb_ver == ALGORITHM_VERSION and kept_fallback.final_score == 60.0


def test_compare_hybrid_batch_embeds_once_and_handles_per_item_limits_and_failures():
    jd2 = {"title": {"raw": "Frontend"}, "requirements": {"requiredSkills": [{"raw": "React"}]}}
    provider = Mock()
    provider.embed.return_value = [[1.0, 0.0], [1.0, 0.0], [0.0, 1.0]]
    batch = compare_hybrid_batch(
        CV,
        {1: JD, 2: {}, 3: jd2},
        {1: 60.0, 2: 50.0, 3: 40.0},
        provider=provider,
        active_status="HYBRID",
    )
    provider.embed.assert_called_once_with(["Java", "Backend\nJava", "Frontend\nReact"])
    assert batch[1].hybrid_score == 66.0 and batch[1].status == "HYBRID"
    assert batch[2].fallback_code == "SEMANTIC_TEXT_UNAVAILABLE" and batch[2].hybrid_score == 50.0
    assert batch[3].semantic_score == 0.0 and batch[3].hybrid_score == 34.0

    unavailable = compare_hybrid_batch(CV, {1: JD}, {1: 60.0})
    assert unavailable[1].fallback_code == "SEMANTIC_MODEL_UNAVAILABLE" and unavailable[1].hybrid_score == 60.0

    failing_provider = Mock()
    failing_provider.embed.side_effect = RuntimeError("model failure")
    failed = compare_hybrid_batch(CV, {1: JD}, {1: 60.0}, provider=failing_provider)
    assert failed[1].fallback_code == "SEMANTIC_EMBEDDING_FAILED" and failed[1].hybrid_score == 60.0
