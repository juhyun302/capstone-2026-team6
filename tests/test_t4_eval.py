import sys

import pytest

from aleph import pipeline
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


@pytest.mark.parametrize("options", [
    ["--mode", "live"],
    ["--mode", "stored", "--live-missing"],
    ["--mode", "stored", "--judge"],
])
def test_t4_fixture_mode_rejects_live_calls(monkeypatch, options):
    monkeypatch.setattr(sys, "argv", [
        "run_evals", "--change", "합성 후보 평가", "--generation-fixtures", *options,
    ])

    with pytest.raises(SystemExit) as exc:
        main()

    assert exc.value.code == 2
