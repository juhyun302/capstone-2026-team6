"""Serve generate_linked_questions to the web client.

Jobs and results live in this process only. There is no login, so bind it to localhost.
"""

from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import threading
import time
import uuid

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import StreamingResponse

from aleph.generation import Complete, check_generation_request, load_prompt
from aleph.pipeline import (
    MAX_CANDIDATES,
    MAX_TOTAL_CANDIDATES,
    generate_linked_questions,
    generate_more_questions,
)
from aleph.retrieval import for_record
from aleph.tools import ReviewRefused, record_human_review, undo_human_review
from aleph.tools.human_review import VERDICTS
from aleph.validation import validate_solution_idea

_STAGES = ["read", "extract", "validate", "generate", "review"]
_POLL_SECONDS = 0.2
_SERVER_FAILURE = "모델 호출에 실패했습니다. 잠시 뒤 다시 시도해 주세요."
_BAD_COUNT = f"문항 수는 1개에서 {MAX_CANDIDATES}개 사이로 골라 주세요."
_BAD_MORE = f"문항 수는 1개에서 {MAX_CANDIDATES}개 사이이고, 한 결과의 후보는 모두 {MAX_TOTAL_CANDIDATES}개까지입니다."


@dataclass
class _Job:
    request: dict
    events: list = field(default_factory=list)
    stage: str = "read"
    lock: threading.Lock = field(default_factory=threading.Lock)
    done: threading.Event = field(default_factory=threading.Event)


def _stage_by_prompt() -> dict:
    return {load_prompt("parse_query"): "extract", load_prompt("design_candidates"): "generate",
            load_prompt("generate_candidate"): "generate", load_prompt("solve_candidate"): "review",
            load_prompt("review_candidate"): "review"}


def _reporting(complete: Complete, job: _Job) -> Complete:
    """Turn model calls into progress events; candidates run in parallel, so stages only move forward."""
    stages = _stage_by_prompt()

    def reported(system: str, user: str, images: list | None = None) -> str:
        stage = stages[system]
        with job.lock:
            # the design call starts only after the extracted idea passed the code checks
            if stage == "generate" and _STAGES.index(job.stage) < _STAGES.index("validate"):
                job.stage = "validate"
                job.events.append({"stage": "validate"})
            if _STAGES.index(stage) > _STAGES.index(job.stage):
                job.stage = stage
                job.events.append({"stage": stage})
        output = complete(system, user, images) if images else complete(system, user)
        if stage == "extract":
            checked = validate_solution_idea(output)
            if checked["status"] == "OK":
                with job.lock:
                    job.events.append({"stage": stage, "solution_idea": checked["solution_idea"]})
        return output

    return reported


def _shown(candidate: dict) -> dict:
    plan = candidate["plan"]
    return {"id": candidate["id"], **candidate["candidate_question"],
            "plan": {"changed_axes": plan["changed_axes"], "added_judgment": plan["added_judgment"]},
            "surface_check": candidate["surface_check"], "transferable": candidate["transferable"],
            "review_result": candidate["review_result"], "ai_review_result": candidate["review_result"]}


def _result_record(job: _Job, output: dict) -> dict:
    request = job.request
    source = request["source_question"]
    return {
        "id": f"res_{uuid.uuid4().hex[:12]}",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "request": {
            "intended_use": request["intended_use"],
            "target_level": request["target_level"],
            "curriculum_scope": request["curriculum_scope"],
            "source": {"label": "입력한 원문", "topic": request["curriculum_scope"],
                       "statement": source["problem"]["text"],
                       "solution": source["explanation"]["text"]},
        },
        "solution_idea": output["solution_idea"],
        "candidates": [_shown(c) for c in output["candidates"] if c["review_result"]],
        **({"references": output["references"]} if "references" in output else {}),
        **({"reference_copy_notices": output["reference_copy_notices"]}
           if "reference_copy_notices" in output else {}),
    }


def _count_ok(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= MAX_CANDIDATES


def _request_of(result: dict) -> dict:
    """The generation request a stored result came from."""
    stored = result["request"]
    return {"source_question": {"problem": {"text": stored["source"]["statement"]},
                                "explanation": {"text": stored["source"]["solution"]}},
            "intended_use": stored["intended_use"], "target_level": stored["target_level"],
            "curriculum_scope": stored["curriculum_scope"]}


def _run(job: _Job, generate, keep, recorder=None) -> None:
    """generate() returns the pipeline output; keep(output) stores it and returns its result id.

    recorder.finish(output, error, result_id) writes the request's trace line when it ends.
    """
    output = failure = None
    try:
        output = generate()
    except Exception as exc:
        failure = type(exc).__name__
        event = {"stage": "error", "error": {
            "status": "SERVER_ERROR", "error_code": "MODEL_CALL_FAILED", "reason": _SERVER_FAILURE}}
    else:
        if output["status"] == "OK":
            event = {"stage": "done", "result_id": keep(output),
                     "solution_idea": output["solution_idea"]}
        else:
            event = {"stage": "error", "error": {
                "status": output["status"], "error_code": output["error_code"],
                "reason": output["reason"]}}
    if recorder is not None:
        try:
            recorder.finish(output, failure, event.get("result_id"))
        except Exception:  # a broken trace must not keep the user's job from finishing
            pass
    with job.lock:
        job.events.append(event)
    job.done.set()


def _stream(job: _Job):
    sent = 0
    while True:
        finished = job.done.is_set()
        with job.lock:
            pending = job.events[sent:]
        for event in pending:
            sent += 1
            yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        if finished and sent == len(job.events):
            return
        time.sleep(_POLL_SECONDS)


def _review_fields(review: dict) -> dict:
    """What the trace keeps of a review result: the verdict fields, not the reason."""
    return {key: review.get(key) for key in ("verdict", "approval_status", "reviewer_type")}


def _candidate_of(results: dict, result_id: str, candidate_id: str) -> dict:
    result = results.get(result_id)
    candidate = next((c for c in (result or {}).get("candidates", [])
                      if c["id"] == candidate_id), None)
    if candidate is None:
        raise HTTPException(404, "후보를 찾을 수 없습니다.")
    return candidate


def create_app(complete: Complete, *, count: int = 3, workers: int = 3,
               render_figure=None, trace=None, request_trace=None, search=None) -> FastAPI:
    """render_figure(figure) -> PNG data URL; without it a statement figure stops before review.

    trace(complete, job_id) -> Complete records each model call of one job (aleph.trace.traced).
    request_trace (aleph.trace.RequestTrace) writes one line per job when it ends.
    search(request, idea) is the search_reference_questions tool bound to an index (RAG).
    """
    app = FastAPI(title="Aleph")
    jobs: dict = {}
    results: dict = {}

    def calls(job_id: str, job: _Job, recorder=None) -> Complete:
        model_calls = trace(complete, job_id) if trace else complete
        return _reporting(recorder.wrap(model_calls) if recorder else model_calls, job)

    def recorder_for(job_id: str, endpoint: str, request: dict):
        return request_trace.start(job_id, endpoint, request) if request_trace else None

    def searching(recorder):
        """The search tool, recorded as a step of the request when there is a trace."""
        if search is None or recorder is None:
            return search
        return recorder.wrap_tool("search_reference_questions", search, for_record)

    def review_tool(endpoint: str, tool: str, run, inputs: dict) -> dict:
        """Run a write tool. With a trace, each click is one line whether it ran or was refused."""
        if request_trace is None:
            return run()
        recorder = request_trace.start_review(f"rev_{uuid.uuid4().hex[:12]}", endpoint, inputs)
        try:
            review = recorder.wrap_tool(tool, run, _review_fields)()
        except ReviewRefused as refused:
            recorder.write(None, refused.code, None)
            raise
        except Exception as exc:
            recorder.write(None, None, type(exc).__name__)
            raise
        recorder.write(_review_fields(review), "RECORDED", None)
        return review

    @app.post("/api/requests")
    def create_job(request: dict = Body(...)) -> dict:
        try:
            source, _ = check_generation_request(request)
        except ValueError as exc:
            message = "이미지 입력은 아직 지원하지 않습니다. 수식·텍스트로 넣어 주세요." \
                if "image" in str(exc) else "원문, 해설, 교육과정 범위를 모두 넣어 주세요."
            raise HTTPException(422, message) from exc
        amount = request.get("count", count)
        if not _count_ok(amount):
            raise HTTPException(422, _BAD_COUNT)
        job_id = f"job_{uuid.uuid4().hex[:12]}"
        job = _Job(request, [{"stage": "read", "source_statement": source["problem"],
                              "candidates": amount}])
        jobs[job_id] = job
        recorder = recorder_for(job_id, "requests", {**request, "count": amount})

        def generate() -> dict:
            return generate_linked_questions(request, calls(job_id, job, recorder), count=amount,
                                             workers=workers, render_figure=render_figure,
                                             search=searching(recorder))

        def keep(output: dict) -> str:
            record = _result_record(job, output)
            results[record["id"]] = record
            return record["id"]

        threading.Thread(target=_run, args=(job, generate, keep, recorder), daemon=True).start()
        return {"jobId": job_id}

    @app.post("/api/results/{result_id}/more")
    def create_more_job(result_id: str, body: dict = Body(...)) -> dict:
        """More candidates on the same SolutionIdea; they join the same result."""
        result = results.get(result_id)
        if result is None:
            raise HTTPException(404, "검토 결과를 찾을 수 없습니다.")
        amount = body.get("count")
        if not _count_ok(amount) or len(result["candidates"]) + amount > MAX_TOTAL_CANDIDATES:
            raise HTTPException(422, _BAD_MORE)
        request, idea = _request_of(result), result["solution_idea"]
        existing = [candidate["statement"] for candidate in result["candidates"]]
        job_id = f"job_{uuid.uuid4().hex[:12]}"
        job = _Job(request, [{"stage": "read", "source_statement": result["request"]["source"]["statement"],
                              "candidates": amount, "back_to": result_id},
                             {"stage": "extract", "solution_idea": idea}], "extract")
        jobs[job_id] = job
        recorder = recorder_for(job_id, "more", {**request, "count": amount})

        def generate() -> dict:
            return generate_more_questions(request, idea, existing, calls(job_id, job, recorder),
                                           count=amount, workers=workers,
                                           render_figure=render_figure,
                                           search=searching(recorder))

        def keep(output: dict) -> str:
            # a candidate can be dropped in review, so the next id comes from the largest one
            number = max(int(candidate["id"][1:]) for candidate in result["candidates"])
            for candidate in output["candidates"]:
                if candidate["review_result"]:
                    number += 1
                    result["candidates"].append({**_shown(candidate), "id": f"p{number}"})
            if "reference_copy_notices" in output:
                result.setdefault("reference_copy_notices", []).extend(output["reference_copy_notices"])
            return result_id

        threading.Thread(target=_run, args=(job, generate, keep, recorder), daemon=True).start()
        return {"jobId": job_id}

    @app.get("/api/jobs/{job_id}/events")
    def job_events(job_id: str) -> StreamingResponse:
        job = jobs.get(job_id)
        if job is None:
            raise HTTPException(404, "요청을 찾을 수 없습니다.")
        return StreamingResponse(_stream(job), media_type="text/event-stream")

    @app.get("/api/results/{result_id}")
    def get_result(result_id: str) -> dict:
        if result_id not in results:
            raise HTTPException(404, "검토 결과를 찾을 수 없습니다.")
        return results[result_id]

    @app.post("/api/results/{result_id}/candidates/{candidate_id}/review")
    def record_review(result_id: str, candidate_id: str, body: dict = Body(...)) -> dict:
        """The person at the screen is the reviewer; the AI's verdict stays in ai_review_result."""
        candidate = _candidate_of(results, result_id, candidate_id)
        decision = {"candidate_id": candidate_id, "reviewer_type": "SELF",
                    "verdict": body.get("verdict"), "reason": body.get("reason")}
        reason = decision["reason"]
        inputs = {"result_id": result_id, "candidate_id": candidate_id, "reviewer_type": "SELF",
                  "verdict": decision["verdict"] if decision["verdict"] in VERDICTS else None,
                  "reason_chars": len(reason) if isinstance(reason, str) else None}
        try:
            return review_tool("review", "record_human_review",
                               lambda: record_human_review(candidate, decision), inputs)
        except ReviewRefused as refused:
            raise HTTPException(409 if refused.code == "FLAGGED" else 422, refused.message)

    @app.delete("/api/results/{result_id}/candidates/{candidate_id}/review")
    def undo_review(result_id: str, candidate_id: str) -> dict:
        """Cancel a person's decision; the candidate is back to the AI's provisional verdict."""
        candidate = _candidate_of(results, result_id, candidate_id)
        try:
            return review_tool("undo_review", "undo_human_review",
                               lambda: undo_human_review(candidate),
                               {"result_id": result_id, "candidate_id": candidate_id})
        except ReviewRefused as refused:
            raise HTTPException(422, refused.message)

    return app
