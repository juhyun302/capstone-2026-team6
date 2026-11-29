"""Per-request operations trace (logs/trace.jsonl, lecture 90 guide) with a scripted model."""

from functools import partial
import hashlib
import json

from fastapi.testclient import TestClient

from aleph.server import create_app
from aleph.trace import REQUEST_SCHEMA, RequestTrace, TraceLog, prompt_versions, traced
from test_server import IDEA, REQUEST, job_events, model, run_more

KEYS = ["schema", "request_id", "ts", "endpoint", "input", "steps", "output", "outcome", "commit",
        "model", "latency_ms", "error"]


def read(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def recorded_app(tmp_path, complete, count=2, calls=False):
    requests = RequestTrace(TraceLog(tmp_path / "logs/trace.jsonl"), model="test-model",
                            commit="abc1234")
    trace = partial(traced, log=TraceLog(tmp_path / "logs/calls.jsonl"), model="test-model") \
        if calls else None
    return TestClient(create_app(complete, count=count, trace=trace, request_trace=requests)), requests


def test_one_request_is_one_line_with_its_steps(tmp_path):
    client, requests = recorded_app(tmp_path, model(count=2))
    job_id = client.post("/api/requests", json=REQUEST).json()["jobId"]
    done = job_events(client, job_id)[-1]

    [line] = read(requests.log.path)
    assert list(line) == KEYS
    assert line["schema"] == REQUEST_SCHEMA and line["request_id"] == job_id
    assert line["endpoint"] == "requests" and line["ts"].endswith("+09:00")
    assert (line["commit"], line["model"], line["error"]) == ("abc1234", "test-model", None)
    versions = prompt_versions()
    assert sorted(step["prompt"] for step in line["steps"]) == sorted(
        [versions["parse_query"], versions["design_candidates"]]
        + [versions["generate_candidate"], versions["solve_candidate"],
           versions["review_candidate"]] * 2)
    assert all(step["status"] == "completed" and step["latency_ms"] >= 0 for step in line["steps"])
    review = next(s for s in line["steps"] if s["prompt"] == versions["review_candidate"])
    assert review["result"]["verdict"] == "USE"
    assert line["outcome"] == "OK"
    assert line["output"]["result_id"] == done["result_id"]
    assert line["output"]["solution_idea"] == IDEA
    assert [c["approval_status"] for c in line["output"]["candidates"]] == ["PROVISIONAL"] * 2


def test_the_line_keeps_hashes_not_the_pasted_text(tmp_path):
    client, requests = recorded_app(tmp_path, model(count=1), count=1)
    job_events(client, client.post("/api/requests", json=REQUEST).json()["jobId"])

    [line] = read(requests.log.path)
    text = json.dumps(line, ensure_ascii=False)
    assert "원문 문항" not in text and "원문 해설" not in text
    problem = REQUEST["source_question"]["problem"]["text"]
    assert line["input"]["problem"] == {
        "sha256": hashlib.sha256(problem.encode("utf-8")).hexdigest(), "chars": len(problem),
        "images": 0}
    assert line["input"]["curriculum_scope"] == REQUEST["curriculum_scope"]
    assert line["input"]["count"] == 1


def test_a_rejected_question_is_an_outcome_not_an_error(tmp_path):
    complete = model(idea={"concept": "미분", "key_elements": None, "mechanism": None})
    client, requests = recorded_app(tmp_path, complete, count=1)
    job_events(client, client.post("/api/requests", json=REQUEST).json()["jobId"])

    [line] = read(requests.log.path)
    assert line["outcome"] == "QUESTION_ERROR" and line["error"] is None
    assert line["output"]["error_code"] == "MISSING_ELEMENTS"
    assert [step["prompt"] for step in line["steps"]] == [prompt_versions()["parse_query"]] * len(
        line["steps"])


def test_a_model_failure_keeps_only_the_error_type(tmp_path):
    def broken(system, user):
        raise ConnectionError("secret-detail")

    client, requests = recorded_app(tmp_path, broken, count=1)
    job_events(client, client.post("/api/requests", json=REQUEST).json()["jobId"])

    [line] = read(requests.log.path)
    assert line["error"] == "ConnectionError" and line["outcome"] is None
    assert line["steps"][0]["status"] == "error"
    assert "secret-detail" not in json.dumps(line, ensure_ascii=False)


def test_more_candidates_are_their_own_request(tmp_path):
    client, requests = recorded_app(tmp_path, model(count=2))
    first = job_events(client, client.post("/api/requests", json=REQUEST).json()["jobId"])
    run_more(client, first[-1]["result_id"], count=2)

    lines = read(requests.log.path)
    assert [line["endpoint"] for line in lines] == ["requests", "more"]
    assert lines[1]["output"]["result_id"] == first[-1]["result_id"]


def test_call_lines_still_go_to_their_own_file(tmp_path):
    client, requests = recorded_app(tmp_path, model(count=1), count=1, calls=True)
    job_events(client, client.post("/api/requests", json=REQUEST).json()["jobId"])

    [line] = read(requests.log.path)
    calls = read(tmp_path / "logs/calls.jsonl")
    assert len(calls) == len(line["steps"])
    assert all(call["trace_id"] == line["request_id"] for call in calls)
