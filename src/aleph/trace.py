"""The operations trace.

logs/calls.jsonl: one JSON line per model call (`traced`). The local server writes its lines
itself (scripts/run_server.py). The deployed worker prints the same lines to its log, and
scripts/tail_trace.py copies them out of `wrangler tail`. A line holds the exam text a teacher
pasted and the model's whole reply, so calls.jsonl stays out of git.

logs/trace.jsonl: one JSON line per request (`RequestTrace`, lecture 90 guide), committed to git.
It keeps hashes and lengths of the pasted text instead of the text itself. A generation request's
steps are its model calls and its search tool call; a person's review click is a request too, with
the write tool as its only step (docs/ARCHITECTURE.md § 8).

Neither holds the key or the password, and an error is kept only as its type or code, because an
error message can quote part of the key.
"""

from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import threading
import time

from aleph.generation import Complete, load_prompt

SCHEMA = "aleph.trace.v1"
PROMPT_NAMES = ("parse_query", "design_candidates", "generate_candidate", "solve_candidate",
                "review_candidate")


class TraceLog:
    """An append-only JSONL file; candidates call the model in parallel, so writes take a lock."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def write(self, line: dict) -> None:
        text = json.dumps(line, ensure_ascii=False) + "\n"
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as file:
                file.write(text)


def _now() -> str:
    """The same form as JavaScript's toISOString, so worker and server lines sort together."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def traced(complete: Complete, trace_id: str | None, *, log: TraceLog, model: str) -> Complete:
    """Record every call of one generation request under trace_id; the reply passes through as is.

    The local model client returns "" for a truncated reply, so an empty output is "incomplete".
    It does not report token counts, so usage stays null on server lines.
    """
    names = {load_prompt(name): name for name in PROMPT_NAMES}

    def call(system: str, user: str, images: list | None = None) -> str:
        line = {"schema": SCHEMA, "ts": _now(), "source": "server", "trace_id": trace_id,
                "prompt": names.get(system), "model": model or None}
        started = time.monotonic()

        def finish(status: str, error: str | None, output: str | None) -> None:
            log.write({**line, "status": status, "error": error,
                       "ms": round((time.monotonic() - started) * 1000), "input": user,
                       "images": len(images or []), "output": output, "usage": None})

        try:
            output = complete(system, user, images) if images else complete(system, user)
        except Exception as exc:
            finish("error", type(exc).__name__, None)
            raise
        finish("completed" if output else "incomplete", None, output)
        return output

    return call


def tail_events(lines):
    """Yield each event `wrangler tail --format json` prints.

    Wrangler indents each event, so it starts with a line that is only "{" and ends with a line
    that is only "}"; strings never hold a raw newline. Its other messages are skipped.
    """
    buffer = []
    for raw in lines:
        line = raw.rstrip("\r\n")
        if line == "{":
            buffer = [line]
        elif buffer:
            buffer.append(line)
            if line == "}":
                try:
                    yield json.loads("\n".join(buffer))
                except ValueError:
                    pass
                buffer = []
        elif line.startswith("{") and line.endswith("}"):
            try:
                yield json.loads(line)
            except ValueError:
                pass


def worker_lines(event: dict) -> list:
    """The trace lines the worker printed during one tail event, in order."""
    found = []
    for log in event.get("logs") or []:
        for part in log.get("message") or []:
            if isinstance(part, str):
                try:
                    part = json.loads(part)
                except ValueError:
                    continue
            if isinstance(part, dict) and part.get("schema") == SCHEMA:
                found.append(part)
    return found


# One line per request ------------------------------------------------------------------------

REQUEST_SCHEMA = "aleph.request.v1"
_KST = timezone(timedelta(hours=9))
_RESULT_KEYS = ("status", "error_code", "concept", "key_elements", "verdict", "approval_status",
                "validity_issue", "curriculum_issue", "transferable", "answer")


def prompt_versions() -> dict:
    """{prompt name: 'name vN'} from each prompt file's `prompt_version` row."""
    found = {}
    for name in PROMPT_NAMES:
        text = (Path(__file__).parent / f"prompts/{name}.md").read_text(encoding="utf-8")
        match = re.search(r"\|\s*`prompt_version`\s*\|\s*(\d+)\s*\|", text)
        found[name] = f"{name} v{match.group(1)}" if match else name
    return found


def git_commit(root: Path) -> str:
    """Short HEAD hash, with -dirty when src/ has uncommitted changes."""
    try:
        head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=root, check=True,
                              capture_output=True, text=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "src"], cwd=root,
                               capture_output=True, text=True).stdout.strip()
        return head + ("-dirty" if dirty else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def _text_summary(part) -> dict:
    text = (part or {}).get("text") or ""
    return {"sha256": hashlib.sha256(text.encode("utf-8")).hexdigest() if text else None,
            "chars": len(text), "images": len((part or {}).get("images") or [])}


def request_input(request: dict) -> dict:
    """What was asked, without the pasted text itself."""
    source = request.get("source_question") or {}
    return {"problem": _text_summary(source.get("problem")),
            "explanation": _text_summary(source.get("explanation")),
            "curriculum_scope": request.get("curriculum_scope"),
            "intended_use": request.get("intended_use"),
            "target_level": request.get("target_level"), "count": request.get("count")}


def _picked(value, depth=0) -> dict:
    """The verdict-like fields of a model reply, found up to three levels down."""
    found = {}
    if isinstance(value, dict) and depth < 3:
        for key, item in value.items():
            if key in _RESULT_KEYS and not isinstance(item, dict):
                found.setdefault(key, item)
            elif isinstance(item, dict):
                for inner, inner_item in _picked(item, depth + 1).items():
                    found.setdefault(inner, inner_item)
    return found


def _step_result(output: str) -> dict:
    if not output:
        return {"chars": 0}
    try:
        return {"chars": len(output), **_picked(json.loads(output))}
    except ValueError:
        return {"chars": len(output), "json": False}


def request_output(output: dict | None, result_id: str | None) -> dict | None:
    if output is None:
        return None

    def candidate(c):
        review = c.get("review_result") or {}
        return {"id": c.get("id"), "status": c.get("status"), "error_code": c.get("error_code"),
                "verdict": review.get("verdict"), "approval_status": review.get("approval_status"),
                "validity_issue": review.get("validity_issue"),
                "curriculum_issue": review.get("curriculum_issue"),
                "transferable": c.get("transferable")}

    return {"status": output.get("status"), "error_code": output.get("error_code"),
            "reason": output.get("reason"), "result_id": result_id,
            "solution_idea": output.get("solution_idea"),
            "candidates": [candidate(c) for c in output.get("candidates") or []],
            **({"references": output["references"]} if "references" in output else {})}


class RequestTrace:
    """Starts one recorder per request; each recorder writes one line when its request ends."""

    def __init__(self, log: TraceLog, *, model: str, commit: str):
        self.log, self.model, self.commit = log, model or None, commit
        self.versions = prompt_versions()
        self.names = {load_prompt(name): name for name in PROMPT_NAMES}

    def start(self, request_id: str, endpoint: str, request: dict) -> "RequestRecorder":
        """A generation request; its input is kept as hashes and lengths (request_input)."""
        return RequestRecorder(self, request_id, endpoint, request_input(request), model=self.model)

    def start_review(self, request_id: str, endpoint: str, input: dict) -> "RequestRecorder":
        """A person's review click: no model is called, the write tool is its only step.
        input holds ids, the verdict and the reason's length, never the reason itself."""
        return RequestRecorder(self, request_id, endpoint, input, model=None)


class RequestRecorder:
    def __init__(self, trace: RequestTrace, request_id: str, endpoint: str, input: dict, *,
                 model: str | None):
        self.trace, self.request_id, self.endpoint = trace, request_id, endpoint
        self.input, self.model = input, model
        self.ts = datetime.now(_KST).isoformat(timespec="seconds")
        self.started = time.monotonic()
        self.steps = []
        self._lock = threading.Lock()

    def wrap(self, complete: Complete) -> Complete:
        """Record each model call of this request as a step; the reply passes through as is."""

        def call(system: str, user: str, images: list | None = None) -> str:
            name = self.trace.names.get(system)
            step = {"prompt": self.trace.versions.get(name, name), "images": len(images or [])}
            started = time.monotonic()
            try:
                output = complete(system, user, images) if images else complete(system, user)
            except Exception as exc:
                step.update(status="error", error=type(exc).__name__, result=None)
                raise
            else:
                step.update(status="completed" if output else "incomplete", error=None,
                            result=_step_result(output))
                return output
            finally:
                step["latency_ms"] = round((time.monotonic() - started) * 1000)
                with self._lock:
                    self.steps.append(step)

        return call

    def wrap_tool(self, name: str, tool, summary):
        """Record each call of a code-called tool (docs/ARCHITECTURE.md § 3) as a step.

        summary(result) is what the step keeps: ids, scores and verdicts, no exam text.
        A refusal with a code (aleph.tools.ReviewRefused) is kept as status refused and its code.
        """

        def call(*args, **kwargs):
            step = {"tool": name}
            started = time.monotonic()
            try:
                result = tool(*args, **kwargs)
            except Exception as exc:
                code = getattr(exc, "code", None)
                refused = isinstance(code, str)
                step.update(status="refused" if refused else "error",
                            error=code if refused else type(exc).__name__, result=None)
                raise
            else:
                step.update(status="completed", error=None, result=summary(result))
                return result
            finally:
                step["latency_ms"] = round((time.monotonic() - started) * 1000)
                with self._lock:
                    self.steps.append(step)

        return call

    def finish(self, output: dict | None, error: str | None, result_id: str | None = None) -> None:
        """The line of a generation request, written when its job ends."""
        self.write(request_output(output, result_id), output.get("status") if output else None,
                   error)

    def write(self, output: dict | None, outcome: str | None, error: str | None) -> None:
        with self._lock:
            steps = list(self.steps)
        self.trace.log.write({
            "schema": REQUEST_SCHEMA, "request_id": self.request_id, "ts": self.ts,
            "endpoint": self.endpoint, "input": self.input, "steps": steps, "output": output,
            "outcome": outcome, "commit": self.trace.commit, "model": self.model,
            "latency_ms": round((time.monotonic() - self.started) * 1000), "error": error})
