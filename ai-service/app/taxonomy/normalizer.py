from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from contextlib import contextmanager
from contextvars import ContextVar
import json
from pathlib import Path
import re
import unicodedata


@dataclass(frozen=True, slots=True)
class TaxonomySkill:
    stable_id: str
    canonical_name: str
    raw: str
    start: int = -1
    end: int = -1


@dataclass(frozen=True, slots=True)
class Taxonomy:
    version: str
    by_alias: dict[str, tuple[str, str]]
    search_aliases: tuple[tuple[str, str, str], ...]
    related_targets: dict[str, tuple[str, ...]] = field(default_factory=dict)
    canonical_names: dict[str, str] = field(default_factory=dict)


def normalize_skill(raw: str) -> TaxonomySkill | None:
    entry = taxonomy().by_alias.get(_key(raw))
    if entry is None:
        return None
    stable_id, canonical_name = entry
    return TaxonomySkill(stable_id=stable_id, canonical_name=canonical_name, raw=raw.strip())


def _alias_pattern(alias: str) -> re.Pattern[str]:
    escaped = re.escape(alias)
    if alias and alias[-1].isalnum():
        return re.compile(rf"(?<![\w]){escaped}(?![\w+#])", re.IGNORECASE)
    if alias and alias[-1] in ("+", "#"):
        return re.compile(rf"(?<![\w]){escaped}(?![A-Za-z_+#])", re.IGNORECASE)
    return re.compile(rf"(?<![\w]){escaped}(?![\w])", re.IGNORECASE)


def extract_known_skills(text: str) -> list[TaxonomySkill]:
    """Return non-overlapping exact/alias matches, longest aliases first.

    Matching is deliberately conservative: a canonical ID is emitted only for a
    term present in the checked-in taxonomy. This avoids silently turning an
    unknown product or acronym into a different skill.
    """
    matches: list[TaxonomySkill] = []
    occupied: list[tuple[int, int]] = []
    seen_ids: set[str] = set()
    for alias, stable_id, canonical_name in taxonomy().search_aliases:
        pattern = _alias_pattern(alias)
        for match in pattern.finditer(text):
            if stable_id in seen_ids:
                break
            if any(match.start() < end and match.end() > start for start, end in occupied):
                continue
            matches.append(TaxonomySkill(
                stable_id=stable_id,
                canonical_name=canonical_name,
                raw=match.group(0),
                start=match.start(),
                end=match.end(),
            ))
            occupied.append((match.start(), match.end()))
            seen_ids.add(stable_id)
            break
    return sorted(matches, key=lambda skill: skill.start)


def taxonomy_version() -> str:
    return taxonomy().version


def related_skill_targets(skill_id: str) -> tuple[str, ...]:
    return taxonomy().related_targets.get(str(skill_id), ())


def canonical_skill_name(skill_id: str) -> str | None:
    return taxonomy().canonical_names.get(str(skill_id))


_runtime_taxonomy: ContextVar[Taxonomy | None] = ContextVar("runtime_taxonomy", default=None)


def taxonomy() -> Taxonomy:
    return _runtime_taxonomy.get() or _seed_taxonomy()


@contextmanager
def use_taxonomy(snapshot: Taxonomy):
    token = _runtime_taxonomy.set(snapshot)
    try:
        yield
    finally:
        _runtime_taxonomy.reset(token)


@lru_cache(maxsize=1)
def _seed_taxonomy() -> Taxonomy:
    source = _taxonomy_path(2)
    payload = json.loads(source.read_text(encoding="utf-8"))
    return build_taxonomy(payload)


def build_taxonomy(payload: dict) -> Taxonomy:
    by_alias: dict[str, tuple[str, str]] = {}
    searchable: dict[str, tuple[str, str]] = {}
    canonical_names: dict[str, str] = {}
    related_map: dict[str, set[str]] = {}
    for skill in payload["skills"]:
        stable_id = str(skill["stableId"])
        canonical_name = str(skill["canonicalName"])
        canonical_names[stable_id] = canonical_name
        for relation in skill.get("relations", []) or ():
            if not isinstance(relation, dict):
                continue
            rel_type = str(relation.get("type") or "").upper()
            target_id = str(relation.get("targetSkillId") or "")
            if not target_id or target_id == stable_id:
                continue
            if rel_type in {"BROADER", "RELATED", "SUPERSEDES"}:
                related_map.setdefault(stable_id, set()).add(target_id)
            elif rel_type == "NARROWER":
                related_map.setdefault(target_id, set()).add(stable_id)
        terms = [canonical_name, str(skill["normalizedName"])]
        for alias in skill.get("aliases", []):
            terms.extend((str(alias["value"]), str(alias["normalized"])))
        for term in terms:
            key = _key(term)
            if not key:
                continue
            by_alias[key] = (stable_id, canonical_name)
            # Prefer a human-readable spelling in extracted payloads, while all
            # spellings still resolve through by_alias during user review.
            searchable.setdefault(term.casefold(), (stable_id, canonical_name))
    search_aliases = tuple(
        (alias, value[0], value[1])
        for alias, value in sorted(searchable.items(), key=lambda item: len(item[0]), reverse=True)
    )
    related_targets = {sid: tuple(sorted(targets)) for sid, targets in related_map.items() if targets}
    return Taxonomy(
        version=str(payload["semanticVersion"]),
        by_alias=by_alias,
        search_aliases=search_aliases,
        related_targets=related_targets,
        canonical_names=canonical_names,
    )


def _key(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).casefold().strip()
    normalized = normalized.replace("–", "-").replace("—", "-")
    return re.sub(r"\s+", " ", normalized)


def _taxonomy_path(version: int = 1) -> Path:
    repository_path = (
        Path(__file__).resolve().parents[3]
        / "contracts"
        / "taxonomy"
        / f"it-skills-v{version}.seed.json"
    )
    if repository_path.exists():
        return repository_path
    container_path = Path(f"/app/contracts/taxonomy/it-skills-v{version}.seed.json")
    if container_path.exists():
        return container_path
    raise RuntimeError("The versioned IT skill taxonomy seed is unavailable")
