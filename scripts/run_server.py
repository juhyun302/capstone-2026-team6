"""Run the Aleph API for the web client on localhost.

    python scripts/run_server.py [--rag questions|solutions]

The key and model come from .env. The server has no login, so do not expose it publicly.
--rag gives design and drafting past exam questions as examples (docs/ARCHITECTURE.md § 4): the
question index (ALEPH_RAG_QUESTION_INDEX) or the one with solutions (ALEPH_RAG_SOLUTION_INDEX),
built by scripts/build_rag_index.py. Off by default until evals compare the three.
Every request is appended to logs/trace.jsonl as one line (committed; hashes instead of the exam
text), and every model call to logs/calls.jsonl (git-ignored; it holds the pasted exam text).
"""

import argparse
from functools import partial
import os
from pathlib import Path
import sys

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from aleph import retrieval  # noqa: E402
from aleph.model_client import load_settings, openai_complete, openai_embed  # noqa: E402
from aleph.server import create_app  # noqa: E402
from aleph.tools import search_reference_questions  # noqa: E402
from aleph.trace import RequestTrace, TraceLog, git_commit, traced  # noqa: E402


INDEXES = {"questions": "exam_questions", "solutions": "exam_solutions"}


def reference_search(choice: str | None):
    """The search_reference_questions tool bound to one index, or None to run without RAG."""
    if choice is None:
        return None
    config = retrieval.load_config()
    try:
        index = retrieval.load_index(retrieval.index_path(INDEXES[choice], config), config)
    except (OSError, ValueError) as exc:
        sys.exit(f"색인을 읽지 못했습니다: {exc}")
    print(f"기출 예시 검색: {index.name} {len(index.items)}문항")
    embed = openai_embed(config["embedding"]["model"], config["embedding"]["dim"])
    return partial(search_reference_questions, index=index, embed=embed, config=config)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rag", choices=sorted(INDEXES), help="기출 예시 검색에 쓸 색인(기본: 끔)")
    args = parser.parse_args()
    load_settings(ROOT / ".env")
    if not os.environ.get("OPENAI_API_KEY"):
        sys.exit("OPENAI_API_KEY가 없습니다. 저장소 루트의 .env에 넣으세요.")
    model = os.environ.get("OPENAI_MODEL", "")
    complete = openai_complete(model, reasoning_effort=os.environ.get("OPENAI_REASONING_EFFORT"))
    calls = TraceLog(ROOT / "logs/calls.jsonl")
    requests = RequestTrace(TraceLog(ROOT / "logs/trace.jsonl"), model=model, commit=git_commit(ROOT))
    print(f"운영 기록: 요청마다 {requests.log.path.relative_to(ROOT)}, "
          f"모델 호출마다 {calls.path.relative_to(ROOT)} (commit {requests.commit}, model {model})")
    search = reference_search(args.rag)
    uvicorn.run(create_app(complete, trace=partial(traced, log=calls, model=model),
                           request_trace=requests, search=search),
                host="127.0.0.1", port=int(os.environ.get("ALEPH_PORT", "8000")))


if __name__ == "__main__":
    main()
