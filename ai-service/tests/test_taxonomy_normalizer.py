from identity_fixtures import legacy_id
from app.taxonomy.normalizer import build_taxonomy, extract_known_skills, normalize_skill, taxonomy_version, use_taxonomy


def test_aliases_resolve_to_stable_canonical_ids() -> None:
    react = normalize_skill("ReactJS")
    postgres = normalize_skill("postgres")

    assert react is not None
    assert react.canonical_name == "React"
    assert react.stable_id == str(legacy_id('d4f49f3b-a28e-5fd3-b558-94beba4054c0'))
    assert postgres is not None
    assert postgres.canonical_name == "PostgreSQL"
    assert taxonomy_version() == "1.0.0"


def test_longest_alias_wins_without_duplicate_canonical_skill() -> None:
    skills = extract_known_skills("Apache Kafka, Kafka, SpringBoot and an InternalPlatformX")

    assert [(skill.canonical_name, skill.raw) for skill in skills] == [
        ("Apache Kafka", "Apache Kafka"),
        ("Spring Boot", "SpringBoot"),
    ]
    assert normalize_skill("InternalPlatformX") is None


def test_cpp_and_csharp_with_version_suffix_do_not_misclassify_as_c() -> None:
    custom = build_taxonomy({
        "semanticVersion": "1.0.99",
        "skills": [
            {"stableId": "101", "canonicalName": "C", "normalizedName": "c", "aliases": [], "status": "ACTIVE"},
            {"stableId": "102", "canonicalName": "C++", "normalizedName": "cpp", "aliases": [], "status": "ACTIVE"},
            {"stableId": "103", "canonicalName": "C#", "normalizedName": "csharp", "aliases": [], "status": "ACTIVE"},
        ],
    })
    with use_taxonomy(custom):
        versioned = extract_known_skills("Modern C++17 and C#12 services")
        assert [skill.canonical_name for skill in versioned] == ["C++", "C#"]

        mixed = extract_known_skills("Embedded C and C++")
        assert [skill.canonical_name for skill in mixed] == ["C", "C++"]
