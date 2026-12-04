"""Build a reference-question index outside the repository (docs/ARCHITECTURE.md § 4).

    python scripts/build_rag_index.py exam_questions
    python scripts/build_rag_index.py exam_solutions

Reads the reviewed exam questions from ALEPH_EXAM_JSONL and writes the index to the path in
ALEPH_RAG_QUESTION_INDEX or ALEPH_RAG_SOLUTION_INDEX (both may be set in .env). Both paths must be
outside the repository: the questions and solutions are a publisher's and may not be published.
Each indexed question is sent once to the OpenAI embedding model, as the permission allows.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from aleph import retrieval  # noqa: E402
from aleph.model_client import load_settings, openai_embed  # noqa: E402


def main():
    config = retrieval.load_config()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("index", choices=sorted(config["indexes"]))
    args = parser.parse_args()
    load_settings(ROOT / ".env")
    if not os.environ.get("OPENAI_API_KEY"):
        sys.exit("OPENAI_API_KEY가 없습니다. 저장소 루트의 .env에 넣으세요.")
    variable = config["source"]["path_env"]
    if not os.environ.get(variable):
        sys.exit(f"{variable}에 기출 문항 JSONL 경로를 넣어 주세요.")
    try:
        source = retrieval.outside_repository(os.environ[variable])
        out = retrieval.index_path(args.index, config)
        raw = source.read_bytes()
        rows = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
        embedding = config["embedding"]
        index = retrieval.build_index(rows, args.index, config,
                                      openai_embed(embedding["model"], embedding["dim"]),
                                      source_sha256=hashlib.sha256(raw).hexdigest())
        retrieval.save_index(index, out)
    except (OSError, ValueError) as exc:
        sys.exit(f"색인을 만들지 못했습니다: {exc}")
    print(f"{args.index}: {len(index['items'])}문항 → {out}")
    for key, value in sorted(index["counts"].items()):
        print(f"  {key}: {value}")


if __name__ == "__main__":
    main()
