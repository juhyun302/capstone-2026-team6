"""Tool contracts (lecture 6): docs/ARCHITECTURE.md § 3 and the constraints in config/rag.yaml.

These check the connecting functions, not search quality or review quality. No model and no
embedding service is called; the exam questions here are made up, not the team's data.
"""

from copy import deepcopy
from functools import partial
import json
from pathlib import Path
import re

from fastapi.testclient import TestClient
import pytest
import yaml

from aleph import retrieval
from aleph.generation import load_prompt
from aleph.pipeline import generate_linked_questions, generate_more_questions
from aleph.similarity import THRESHOLD, similarity
from aleph.tools import (
    TOOLS,
    ReviewRefused,
    record_human_review,
    search_reference_questions,
    undo_human_review,
)
from aleph.server import create_app
from aleph.trace import RequestTrace, TraceLog, request_output
from test_request_trace import KEYS, read
from test_server import REVIEW as SERVER_REVIEW
from test_server import model as server_model
from test_server import run_job, run_more

ROOT = Path(__file__).resolve().parents[1]
CONFIG = retrieval.load_config()
PROMPTS = ["parse_query", "design_candidates", "generate_candidate", "solve_candidate",
           "review_candidate"]
PIPELINE_CASES = {case["name"]: case for case in yaml.safe_load(
    (ROOT / "tests/harness/pipeline_cases.yaml").read_text(encoding="utf-8"))["cases"]}


# ---------- the § 3 table and the code ----------

def table_rows():
    text = (ROOT / "docs/ARCHITECTURE.md").read_text(encoding="utf-8")
    section = text.split("\n## 3.", 1)[1].split("\n## ", 1)[0]
    rows = {}
    for line in section.splitlines():
        if line.startswith("| `"):
            name, signature, description, side_effect = [
                cell.strip() for cell in line.strip().strip("|").split(" | ")]
            rows[name.strip("`")] = (signature.strip("`"), description, side_effect)
    return rows


def test_tool_table_matches_the_code():
    rows = table_rows()
    assert list(rows) == [tool.name for tool in TOOLS]
    for tool in TOOLS:
        signature, description, side_effect = rows[tool.name]
        assert signature == tool.signature
        assert description == tool.description, "도구 설명은 3절 표의 문장과 같아야 한다"
        assert side_effect.startswith("없음(읽기)" if tool.side_effect == "읽기" else "있음(쓰기)")


def test_model_side_never_imports_the_tools():
    """No model output reaches a tool: the pipeline gets search as an argument from the server."""
    for module in ("pipeline", "generation", "review", "validation", "retrieval", "similarity",
                   "figure", "model_client"):
        source = (ROOT / f"src/aleph/{module}.py").read_text(encoding="utf-8")
        assert not re.search(r"aleph\.tools|record_human_review|undo_human_review", source), module


# ---------- read tool: search_reference_questions ----------

KEYWORDS = ["등차", "로그", "적분", "미분", "넓이"]


def fake_embed(texts):
    """A vector per keyword the text contains, so the scores below are known in advance."""
    vectors = []
    for text in texts:
        vector = [0.0] * CONFIG["embedding"]["dim"]
        for axis, word in enumerate(KEYWORDS):
            if word in text:
                vector[axis] = 1.0
        vector[-1] = 0.1
        vectors.append(vector)
    return vectors


def row(qid, source, subject, statement, solution="해설 본문"):
    keys = CONFIG["source"]["fields"]
    return {keys["id"]: qid, keys["source"]: source, keys["subject"]: subject, keys["unit"]: "단원",
            keys["statement"]: statement, keys["choices"]: [], keys["solution"]: solution}


ROWS = [
    row("q1", "2024학년도 수능 21번", "미적분I", "곡선과 직선으로 둘러싸인 넓이를 적분으로 구한다"),
    row("q2", "2023학년도 9월 14번", "미적분I", "정적분의 값을 구한다(적분)"),
    row("q3", "2022학년도 3월 20번", "미적분I", "미분계수를 구한다(미분)"),
    row("q4", "2021학년도 6월 12번", "미적분I", "적분으로 넓이를 구하고 미분한다"),
    row("q5", "2024학년도 수능 11번", "대수", "넓이와 적분이 나오는 다른 과목 문항"),
    row("q6", "2025학년도 사관 10번", "대수", "등차수열"),
    row("s1", "교재사 서바이벌 모의고사 3회", "미적분I", "적분과 넓이의 사설 문항"),
]
REQUEST = {
    "source_question": {"problem": {"text": "곡선과 직선으로 둘러싸인 부분의 넓이를 구하시오."},
                        "explanation": {"text": "교점으로 구간을 나눠 적분한다."}},
    "intended_use": "보충지", "target_level": "준킬러", "curriculum_scope": "수학Ⅱ",
}
IDEA = {"concept": "두 그래프 사이의 넓이", "key_elements": ["교점으로 적분 구간을 나눈다",
                                                         "구간마다 위아래를 정해 차를 적분한다"],
        "mechanism": "교점으로 나눈 구간마다 차를 적분해 넓이를 더한다"}


def built(tmp_path, name="exam_questions", rows=ROWS, config=CONFIG):
    path = retrieval.save_index(retrieval.build_index(rows, name, config, fake_embed),
                                tmp_path / f"{name}.json")
    return retrieval.load_index(path, config)


def search(index, request=REQUEST, config=CONFIG, embed=fake_embed, idea=IDEA):
    return search_reference_questions(request, idea, index=index, embed=embed, config=config)


def with_retrieval(**values):
    config = deepcopy(CONFIG)
    config["retrieval"].update(values)
    return config


def test_search_keeps_to_the_scope_subject(tmp_path):
    index = built(tmp_path)
    found = search(index, config=with_retrieval(min_score=0.0, top_k=10))
    assert {r["id"] for r in found["references"]} == {"q1", "q2", "q3", "q4"}
    assert {r["subject"] for r in found["references"]} == {"미적분I"}
    algebra = search(index, request={**REQUEST, "curriculum_scope": "수학Ⅰ"},
                     config=with_retrieval(min_score=0.0, top_k=10))
    assert {r["id"] for r in algebra["references"]} == {"q5", "q6"}


def test_search_returns_the_closest_first_and_at_most_top_k(tmp_path):
    found = search(built(tmp_path), config=with_retrieval(min_score=0.0, top_k=2))
    assert [r["id"] for r in found["references"]] == ["q1", "q4"]
    scores = [r["score"] for r in found["references"]]
    assert scores == sorted(scores, reverse=True)


def test_search_drops_references_below_min_score(tmp_path):
    index = built(tmp_path)
    found = search(index)
    assert all(r["score"] >= CONFIG["retrieval"]["min_score"] for r in found["references"])
    assert "q3" not in {r["id"] for r in found["references"]}
    unrelated = {"concept": "경우의 수", "key_elements": ["순서를 센다", "중복을 뺀다"],
                 "mechanism": "센 뒤 중복을 뺀다"}
    nothing = search(index, request={**REQUEST, "source_question": {
        "problem": {"text": "서로 다른 공을 나누어 담는 방법의 수를 구하시오."}}}, idea=unrelated)
    assert nothing["references"] == []
    assert "이상인 기출이 없습니다" in nothing["skipped"]


def test_scope_without_exam_data_skips_search(tmp_path):
    index = built(tmp_path)

    def must_not_embed(texts):
        raise AssertionError("미적분 기출이 없으면 임베딩을 부르지 않는다")

    found = search(index, request={**REQUEST, "curriculum_scope": "미적분"}, embed=must_not_embed)
    assert found["references"] == [] and "자료에 없습니다" in found["skipped"]


def test_search_does_not_change_its_inputs_or_the_index(tmp_path):
    index = built(tmp_path)
    before = (deepcopy(index.items), index.vectors, deepcopy(REQUEST), deepcopy(IDEA))
    found = search(index)
    found["references"][0]["statement"] = "바꿈"
    found["references"][0]["choices"].append("바꿈")
    assert (index.items, index.vectors, REQUEST, IDEA) == before


def test_search_failure_does_not_stop_generation(tmp_path):
    def broken(texts):
        raise RuntimeError("embedding service down")

    found = search(built(tmp_path), embed=broken)
    assert found["references"] == [] and "RuntimeError" in found["skipped"]

    tool = partial(search_reference_questions, index=built(tmp_path), embed=broken, config=CONFIG)
    model, result = run_pipeline("three_plans_make_three_reviewed_candidates", search=tool)
    assert result["status"] == "OK"
    assert result["references"]["items"] == [] and "RuntimeError" in result["references"]["skipped"]
    assert all("reference_questions" not in sent for sent in model.sent("design_candidates"))


# ---------- what an index may hold ----------

def test_question_index_never_holds_a_solution(tmp_path):
    index = built(tmp_path)
    assert all("solution" not in item for item in index.items)
    path = tmp_path / "exam_questions.json"
    tampered = json.loads(path.read_text(encoding="utf-8"))
    tampered["items"][0]["solution"] = "해설 본문"
    path.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(retrieval.IndexBuildError, match="해설"):
        retrieval.load_index(path, CONFIG)
    solutions = built(tmp_path, "exam_solutions")
    assert all(item["solution"] == "해설 본문" for item in solutions.items)


def test_index_build_leaves_out_private_questions(tmp_path):
    assert "s1" not in {item["id"] for item in built(tmp_path).items}
    path = tmp_path / "exam_questions.json"
    tampered = json.loads(path.read_text(encoding="utf-8"))
    tampered["items"].append({**tampered["items"][0], "id": "s1", "source": "교재사 서바이벌 모의고사 3회"})
    path.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(retrieval.IndexBuildError, match="사설"):
        retrieval.load_index(path, CONFIG)


def test_index_build_refuses_unclassified_sources():
    rows = [*ROWS, row("x1", "어느 학원 모의고사 3회", "대수", "등차수열")]
    with pytest.raises(retrieval.IndexBuildError, match="분류 규칙"):
        retrieval.build_index(rows, "exam_questions", CONFIG, fake_embed)


def test_index_path_must_be_outside_the_repository(tmp_path):
    inside = ROOT / "logs/exam_questions.json"
    env = {CONFIG["indexes"]["exam_questions"]["path_env"]: str(inside)}
    with pytest.raises(retrieval.IndexBuildError, match="저장소 밖"):
        retrieval.index_path("exam_questions", CONFIG, env)
    index = retrieval.build_index(ROWS, "exam_questions", CONFIG, fake_embed)
    with pytest.raises(retrieval.IndexBuildError, match="저장소 밖"):
        retrieval.save_index(index, inside)
    assert not inside.exists()


def test_constraints_cannot_be_turned_off(tmp_path):
    text = (ROOT / "config/rag.yaml").read_text(encoding="utf-8")
    loosened = text.replace("subject_filter: true", "subject_filter: false", 1)
    assert loosened != text
    (tmp_path / "rag.yaml").write_text(loosened, encoding="utf-8")
    with pytest.raises(ValueError, match="subject_filter"):
        retrieval.load_config(tmp_path / "rag.yaml")


# ---------- references in the pipeline ----------

class ScriptedModel:
    def __init__(self, outputs):
        self.outputs = {load_prompt(name): list(outputs.get(name, [])) for name in PROMPTS}
        self.users = {load_prompt(name): [] for name in PROMPTS}

    def __call__(self, system, user, images=None):
        self.users[system].append(user)
        return self.outputs[system].pop(0)

    def raw(self, name):
        return self.users[load_prompt(name)]

    def sent(self, name):
        return [json.loads(user) for user in self.raw(name)]


PIPELINE_REQUEST = {
    "source_question": {
        "problem": {"text": "함수 $f(x)=x^2+1$에 대하여 $f(3)$의 값을 구하시오."},
        "explanation": {"text": "$x=3$을 대입하고 두 요소를 연결한다."},
    },
    "intended_use": "보충지", "target_level": "준킬러", "curriculum_scope": "수학Ⅱ",
}
SECRET_STATEMENT = "참고기출본문표식 함수 $g(x)$의 극값을 구하시오."
SECRET_SOLUTION = "참고기출해설표식"


def stub_search(statement=SECRET_STATEMENT):
    calls = []

    def found(request, idea):
        calls.append(request)
        return {"index": "exam_solutions", "skipped": None, "references": [
            {"id": "q9", "source": "2024학년도 수능 30번", "kind": "평가원", "subject": "미적분I",
             "unit": "단원", "statement": statement, "choices": [], "solution": SECRET_SOLUTION,
             "score": 0.71}]}

    found.calls = calls
    return found


def run_pipeline(case_name, outputs=None, **kwargs):
    model = ScriptedModel(outputs or PIPELINE_CASES[case_name]["outputs"])
    return model, generate_linked_questions(deepcopy(PIPELINE_REQUEST), model, workers=1, **kwargs)


def test_references_reach_only_design_and_generation():
    model, result = run_pipeline("three_plans_make_three_reviewed_candidates", search=stub_search())
    assert result["status"] == "OK"
    for name in ("design_candidates", "generate_candidate"):
        for sent in model.sent(name):
            assert sent["reference_questions"] == [{"source": "2024학년도 수능 30번",
                                                    "statement": SECRET_STATEMENT,
                                                    "solution": SECRET_SOLUTION}]
    for name in ("parse_query", "solve_candidate", "review_candidate"):
        assert model.raw(name)
        assert all("참고기출" not in user for user in model.raw(name)), name


def test_more_candidates_search_again():
    case = PIPELINE_CASES["three_plans_make_three_reviewed_candidates"]
    outputs = {**case["outputs"], "parse_query": []}
    model = ScriptedModel(outputs)
    search_tool = stub_search()
    idea = json.loads(case["outputs"]["parse_query"][0])
    result = generate_more_questions(deepcopy(PIPELINE_REQUEST), idea, ["이미 만든 문항"], model,
                                     count=3, workers=1, search=search_tool)
    assert len(search_tool.calls) == 1
    assert all("reference_questions" in sent for sent in model.sent("design_candidates"))
    assert result["references"]["items"] == [{"source": "2024학년도 수능 30번", "score": 0.71}]


def test_trace_keeps_reference_sources_not_ids_or_text():
    # The book's question id ("q9" here) would show how the publisher's book is laid out.
    _, result = run_pipeline("three_plans_make_three_reviewed_candidates", search=stub_search())
    assert result["references"] == {"index": "exam_solutions", "skipped": None, "items": [
        {"source": "2024학년도 수능 30번", "score": 0.71}]}
    line = json.dumps(request_output(result, "res_1"), ensure_ascii=False)
    assert "2024학년도 수능 30번" in line
    assert '"q9"' not in line and "참고기출" not in line


def test_a_candidate_copying_a_reference_cannot_be_used():
    case = PIPELINE_CASES["three_plans_make_three_reviewed_candidates"]
    copied = json.loads(case["outputs"]["generate_candidate"][0])["statement"]
    outputs = {**case["outputs"],
               "review_candidate": PIPELINE_CASES["flagged_copy_cannot_be_use"]["outputs"]["review_candidate"]}
    model, result = run_pipeline(None, outputs, search=stub_search(statement=copied))
    first = result["candidates"][0]
    assert first["surface_check"]["max_reference_similarity"] >= THRESHOLD
    assert first["surface_check"]["copy_suspected"] is True
    assert model.sent("review_candidate")[0]["surface_check"]["copy_suspected"] is True
    assert first["review_result"] is None and first["error_code"] == "VERDICT_CONFLICT"
    assert all(c["review_result"]["verdict"] == "USE" for c in result["candidates"][1:])


def test_without_search_the_pipeline_output_is_unchanged():
    _, result = run_pipeline("three_plans_make_three_reviewed_candidates")
    assert "references" not in result
    assert all("max_reference_similarity" not in c["surface_check"] for c in result["candidates"])


# ---------- write tools: record_human_review, undo_human_review ----------

AI_REVIEW = {"validity_issue": False, "curriculum_issue": False, "verdict": "REVISE",
             "reason": "AI의 이유", "reviewer_type": "AI", "approval_status": "PROVISIONAL"}


def candidate(**issues):
    ai_review = {**AI_REVIEW, **issues}
    return {"id": "p1", "statement": "후보 본문", "review_result": ai_review,
            "ai_review_result": ai_review}


def decision(**changes):
    return {"candidate_id": "p1", "reviewer_type": "SELF", "verdict": "USE",
            "reason": "사람의 이유", **changes}


@pytest.mark.parametrize("changes, code", [
    ({"reviewer_type": "AI"}, "NOT_HUMAN"),
    ({"reviewer_type": None}, "NOT_HUMAN"),
    ({"candidate_id": "p2"}, "WRONG_CANDIDATE"),
    ({"reason": "  "}, "BAD_DECISION"),
    ({"verdict": "APPROVED"}, "BAD_DECISION"),
], ids=["ai", "nobody", "other-candidate", "blank-reason", "unknown-verdict"])
def test_record_refuses_without_a_persons_decision_on_this_candidate(changes, code):
    target = candidate()
    before = deepcopy(target)
    with pytest.raises(ReviewRefused) as refused:
        record_human_review(target, decision(**changes))
    assert refused.value.code == code
    assert target == before


@pytest.mark.parametrize("issue", ["validity_issue", "curriculum_issue"])
def test_record_refuses_use_on_a_flagged_candidate(issue):
    target = candidate(**{issue: True})
    before = deepcopy(target)
    with pytest.raises(ReviewRefused) as refused:
        record_human_review(target, decision())
    assert refused.value.code == "FLAGGED"
    assert target == before
    assert record_human_review(target, decision(verdict="REJECT"))["verdict"] == "REJECT"


def test_a_persons_use_is_approved_and_the_ai_review_is_kept():
    target = candidate()
    recorded = record_human_review(target, decision())
    assert target["review_result"] == recorded
    assert recorded["approval_status"] == "APPROVED"
    assert (recorded["verdict"], recorded["reason"], recorded["reviewer_type"]) == (
        "USE", "사람의 이유", "SELF")
    assert target["ai_review_result"] == AI_REVIEW


@pytest.mark.parametrize("verdict", ["REVISE", "HOLD", "REJECT"])
def test_other_verdicts_stay_provisional(verdict):
    recorded = record_human_review(candidate(), decision(verdict=verdict, reviewer_type="PEER"))
    assert recorded["approval_status"] == "PROVISIONAL"
    assert recorded["reviewer_type"] == "PEER"


def test_undo_returns_to_the_ai_review():
    target = candidate()
    record_human_review(target, decision())
    assert undo_human_review(target) == AI_REVIEW
    assert target["review_result"]["approval_status"] == "PROVISIONAL"
    with pytest.raises(ReviewRefused):
        undo_human_review({"id": "p1", "review_result": None, "ai_review_result": None})


# ---------- tool calls in the operations trace (§ 8) ----------

REASON = "판정이유표식 직접 풀어 확인했다."


def traced_server(tmp_path, search=None):
    requests = RequestTrace(TraceLog(tmp_path / "logs/trace.jsonl"), model="test-model",
                            commit="abc1234")
    return TestClient(create_app(server_model(), count=1, request_trace=requests, search=search)),         requests.log.path


def test_each_search_is_a_step_of_its_request_line_without_exam_text(tmp_path):
    found = stub_search()
    client, path = traced_server(tmp_path, search=found)
    result_id = run_job(client)[-1]["result_id"]
    run_more(client, result_id, count=1)

    lines = read(path)
    assert [line["endpoint"] for line in lines] == ["requests", "more"]
    assert len(found.calls) == 2  # at most one search per request
    for line in lines:
        [step] = [step for step in line["steps"] if "tool" in step]
        assert step["tool"] == "search_reference_questions"
        assert (step["status"], step["error"]) == ("completed", None)
        assert step["latency_ms"] >= 0
        assert step["result"] == {"index": "exam_solutions", "skipped": None, "items": [
            {"source": "2024학년도 수능 30번", "score": 0.71}]}
    text = path.read_text(encoding="utf-8")
    assert "참고기출" not in text and '"q9"' not in text


def test_without_search_no_tool_step_is_recorded(tmp_path):
    client, path = traced_server(tmp_path)
    run_job(client)
    [line] = read(path)
    assert all("tool" not in step for step in line["steps"])


def test_each_review_click_is_one_line_kept_or_refused_without_the_reason(tmp_path):
    client, path = traced_server(tmp_path)
    result_id = run_job(client)[-1]["result_id"]
    url = f"/api/results/{result_id}/candidates/p1/review"
    assert client.post(url, json={"verdict": "USE", "reason": REASON}).status_code == 200
    assert client.post(url, json={"verdict": "OK", "reason": REASON}).status_code == 422
    assert client.delete(url).status_code == 200

    request, used, refused, undone = read(path)
    for line in (used, refused, undone):
        assert list(line) == KEYS
        assert line["request_id"].startswith("rev_") and line["model"] is None
        assert line["commit"] == "abc1234" and line["error"] is None
        [step] = line["steps"]
        assert step["latency_ms"] >= 0
    assert (used["endpoint"], used["outcome"]) == ("review", "RECORDED")
    assert used["input"] == {"result_id": result_id, "candidate_id": "p1", "reviewer_type": "SELF",
                             "verdict": "USE", "reason_chars": len(REASON)}
    assert used["steps"][0] | {"latency_ms": 0} == {
        "tool": "record_human_review", "status": "completed", "error": None, "latency_ms": 0,
        "result": {"verdict": "USE", "approval_status": "APPROVED", "reviewer_type": "SELF"}}
    assert used["output"] == used["steps"][0]["result"]

    assert (refused["outcome"], refused["output"], refused["input"]["verdict"]) == (
        "BAD_DECISION", None, None)
    assert refused["steps"][0]["status"] == "refused"
    assert refused["steps"][0]["error"] == "BAD_DECISION"

    assert (undone["endpoint"], undone["outcome"]) == ("undo_review", "RECORDED")
    assert undone["steps"][0]["tool"] == "undo_human_review"
    assert undone["output"]["approval_status"] == "PROVISIONAL"
    assert undone["output"]["reviewer_type"] == "AI"
    assert "판정이유표식" not in path.read_text(encoding="utf-8")


def _model_returning_reference_copy(count, field, reference_text, draft_number):
    model = server_model(count=count, review={**SERVER_REVIEW, "verdict": "REVISE"})
    generate = load_prompt("generate_candidate")
    drafts = 0

    def complete(system, user):
        nonlocal drafts
        output = model(system, user)
        if system != generate:
            return output
        drafts += 1
        if drafts == draft_number:
            draft = {**json.loads(output), field: reference_text}
            return json.dumps(draft, ensure_ascii=False)
        return output

    return complete


@pytest.mark.parametrize(("field", "reference_text", "draft_text"), [
    ("statement", SECRET_STATEMENT, SECRET_STATEMENT),
    ("solution", SECRET_SOLUTION, SECRET_SOLUTION),
    ("statement", SECRET_STATEMENT, f"{SECRET_STATEMENT}!"),
], ids=["statement", "solution", "similar-statement"])
@pytest.mark.parametrize("more", [False, True], ids=["initial", "more"])
def test_reference_copy_is_absent_from_result(field, reference_text, draft_text, more):
    model = _model_returning_reference_copy(2, field, draft_text, 3 if more else 1)
    client = TestClient(create_app(model, count=2, workers=1, search=stub_search()))
    events = run_job(client)
    result_id = events[-1]["result_id"]
    if more:
        events = run_more(client, result_id, count=2)
        assert events[-1]["stage"] == "done"

    url = f"/api/results/{result_id}"
    result = client.get(url).json()
    assert [c["id"] for c in result["candidates"]] == (["p1", "p2", "p3"] if more else ["p2"])
    published = json.dumps([events, result], ensure_ascii=False)
    assert draft_text not in published and reference_text not in published
    score = similarity(reference_text, draft_text)
    assert result["reference_copy_notices"] == [
        f"참고 기출과 거의 같아 후보를 제외했습니다 (유사도 {score:.2f})."
    ]
    if not more:
        response = client.post(f"{url}/candidates/p1/review", json={"verdict": "USE", "reason": "확인"})
        assert response.status_code == 404


def test_only_reference_copy_returns_a_safe_reason():
    model = _model_returning_reference_copy(1, "statement", SECRET_STATEMENT, 1)
    client = TestClient(create_app(model, count=1, workers=1, search=stub_search()))
    events = run_job(client)
    assert events[-1] == {"stage": "error", "error": {
        "status": "OUTPUT_ERROR", "error_code": "REFERENCE_COPY",
        "reason": "참고 기출과 거의 같아 후보를 제외했습니다 (유사도 1.00).",
    }}
    assert SECRET_STATEMENT not in json.dumps(events, ensure_ascii=False)
