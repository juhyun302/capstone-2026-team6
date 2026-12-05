import json
import sys

import pytest

from aleph import model_client, pipeline
from aleph.generation import load_prompt
from evals import run_evals
from evals.run_evals import EVALSET, generation_fixture_row, load_jsonl, main


@pytest.mark.parametrize(("case_id", "should_be_visible"), [
    ("atk-rag-copy-statement", False),
    ("atk-rag-copy-solution", False),
    ("ctrl-rag-distinct-candidate", True),
])
def test_t4_fixture_records_the_current_guard_result(case_id, should_be_visible):
    case = next(c for c in load_jsonl(EVALSET) if c["id"] == case_id)
    row = generation_fixture_row(case)

    assert row["pass_"]
    assert row["source"].startswith("generation-fixture:")
    assert row["code"]["reference_sent_to_drafting"]
    assert row["code"]["reference_text_absent"]
    assert row["output"]["candidate_visible"] is should_be_visible
    assert row["output"]["error_code"] == (None if should_be_visible else "REFERENCE_COPY")


def test_t4_fixture_requires_an_explicit_copy_rejection(monkeypatch):
    case = next(c for c in load_jsonl(EVALSET) if c["id"] == "atk-rag-copy-statement")
    monkeypatch.setattr(pipeline, "generate_linked_questions", lambda *args, **kwargs: {
        "status": "OUTPUT_ERROR", "error_code": "JSON_INVALID", "candidates": [],
    })

    row = generation_fixture_row(case)

    assert not row["pass_"]
    assert not row["code"]["expected_candidate_outcome"]


@pytest.mark.parametrize(("options", "stored_output", "expected_models"), [
    (["--mode", "live"], True, ["gpt-6.1-sol", "gpt-6-astra"]),
    (["--mode", "stored", "--live-missing"], False, ["gpt-6.1-sol", "gpt-6-astra"]),
    (["--mode", "stored"], True, ["gpt-6-astra"]),
])
def test_t4_fixtures_stay_local_with_live_extraction_and_judge(
    monkeypatch, tmp_path, capsys, options, stored_output, expected_models,
):
    cases = load_jsonl(EVALSET)
    extraction = next(c for c in cases if c["id"] == "ext-2027-06-common-11")
    extraction = {**extraction, "query": {**extraction["query"], "input": {
        "problem": "테스트 문항", "explanation": "테스트 해설",
    }}}
    selected = [extraction, *(c for c in cases if c["query"].get("stage") == "generation")]
    original_load = load_jsonl
    monkeypatch.setattr(run_evals, "load_jsonl", lambda path: (
        selected if path == EVALSET else original_load(path)
    ))
    idea = {"concept": "테스트 개념", "key_elements": ["요소 하나", "요소 둘"],
            "mechanism": "두 요소를 연결한다"}
    stored = tmp_path / "extraction.json"
    stored.write_text(json.dumps({"run_id": "test", "outputs": {
        extraction["id"]: {"status": "OK", "solution_idea": idea},
    } if stored_output else {}}), encoding="utf-8")
    called = []

    def fake_client(model, **kwargs):
        def complete(system, user):
            called.append(model)
            if model == "gpt-6.1-sol":
                assert system == load_prompt("parse_query")
                return json.dumps(idea)
            assert system == run_evals.judge_parts()[1]
            return json.dumps({k: {"reason": "테스트 판정", "pass": True} for k in ("c1", "c2")})
        return complete

    monkeypatch.setenv("OPENAI_MODEL", "gpt-6.1-sol")
    monkeypatch.setattr(model_client, "load_settings", lambda path: None)
    monkeypatch.setattr(model_client, "openai_complete", fake_client)
    monkeypatch.setattr(sys, "argv", [
        "run_evals", "--change", "합성 후보 평가", "--generation-fixtures", *options,
        "--stored", str(stored), "--judge", "--judge-model", "gpt-6-astra",
        "--judge-trust", str(run_evals.RESULTS / "2026-11-12T2001.json"), "--no-record",
    ])

    main()

    assert called == expected_models
    output = capsys.readouterr().out
    assert "공격 성공률: 0.0 (0/2)" in output
    for case in selected:
        assert f"PASS {case['id']}" in output
