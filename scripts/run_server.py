"""Run the Aleph API for the web client on localhost.

    python scripts/run_server.py

The key and model come from .env. The server has no login, so do not expose it publicly.
Every request is appended to logs/trace.jsonl as one line (committed; hashes instead of the exam
text), and every model call to logs/calls.jsonl (git-ignored; it holds the pasted exam text).
"""

from functools import partial
import os
from pathlib import Path
import sys

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from aleph.model_client import load_settings, openai_complete  # noqa: E402
from aleph.server import create_app  # noqa: E402
from aleph.trace import RequestTrace, TraceLog, git_commit, traced  # noqa: E402


def main():
    load_settings(ROOT / ".env")
    if not os.environ.get("OPENAI_API_KEY"):
        sys.exit("OPENAI_API_KEY가 없습니다. 저장소 루트의 .env에 넣으세요.")
    model = os.environ.get("OPENAI_MODEL", "")
    complete = openai_complete(model, reasoning_effort=os.environ.get("OPENAI_REASONING_EFFORT"))
    calls = TraceLog(ROOT / "logs/calls.jsonl")
    requests = RequestTrace(TraceLog(ROOT / "logs/trace.jsonl"), model=model, commit=git_commit(ROOT))
    print(f"운영 기록: 요청마다 {requests.log.path.relative_to(ROOT)}, "
          f"모델 호출마다 {calls.path.relative_to(ROOT)} (commit {requests.commit}, model {model})")
    uvicorn.run(create_app(complete, trace=partial(traced, log=calls, model=model),
                           request_trace=requests),
                host="127.0.0.1", port=int(os.environ.get("ALEPH_PORT", "8000")))


if __name__ == "__main__":
    main()
