"""Search cases for a built index, without calling any model (docs/ARCHITECTURE.md § 4).

    python scripts/check_rag_index.py exam_questions
    python scripts/check_rag_index.py exam_solutions

Each indexed question in turn is the query; the others of its subject are searched, itself left
out. A hit is a result in the same unit (중단원) as the query, as the team labeled the data.
Prints the hit rate at rank 1 and within top_k, and how scores of same-unit and other-unit
results spread, to compare with min_score in config/rag.yaml. Prints no question text.
"""

import argparse
from pathlib import Path
import statistics
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from aleph import retrieval  # noqa: E402
from aleph.model_client import load_settings  # noqa: E402


def quantiles(values):
    cuts = statistics.quantiles(values, n=20)
    return f"5% {cuts[0]:.2f} · 25% {cuts[4]:.2f} · 50% {cuts[9]:.2f} · 75% {cuts[14]:.2f} · 95% {cuts[18]:.2f}"


def main():
    config = retrieval.load_config()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("index", choices=sorted(config["indexes"]))
    args = parser.parse_args()
    load_settings(ROOT / ".env")
    try:
        index = retrieval.load_index(retrieval.index_path(args.index, config), config)
    except (OSError, ValueError) as exc:
        sys.exit(f"색인을 읽지 못했습니다: {exc}")
    top_k, min_score = config["retrieval"]["top_k"], config["retrieval"]["min_score"]
    by_subject = {}
    for i, item in enumerate(index.items):
        by_subject.setdefault(item["subject"], []).append(i)

    first_hits, any_hits, kept, same, other, queries = 0, 0, 0, [], [], 0
    for subject, pool in by_subject.items():
        for q in pool:
            query = index.vectors[q]
            scored = sorted(((sum(a * b for a, b in zip(query, index.vectors[i])), i)
                             for i in pool if i != q), reverse=True)
            unit = index.items[q]["unit"]
            hits = [index.items[i]["unit"] == unit for _, i in scored[:top_k]]
            first_hits += hits[0]
            any_hits += any(hits)
            kept += sum(score >= min_score for score, _ in scored[:top_k])
            for score, i in scored[:top_k]:
                (same if index.items[i]["unit"] == unit else other).append(score)
            queries += 1
    print(f"{index.name}: 질의 {queries}개(과목마다 자기 자신을 뺀 같은 과목 문항에서 검색)")
    print(f"  1위가 같은 중단원: {first_hits / queries:.1%}")
    print(f"  상위 {top_k}개 안에 같은 중단원: {any_hits / queries:.1%}")
    print(f"  상위 {top_k}개 점수 — 같은 중단원: {quantiles(same)}")
    print(f"  상위 {top_k}개 점수 — 다른 중단원: {quantiles(other)}")
    print(f"  min_score {min_score} 이상으로 남는 비율: {kept / (queries * top_k):.1%}")


if __name__ == "__main__":
    main()
