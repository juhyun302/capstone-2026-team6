"""The runner keeps holdout out of development runs and refuses to call the model on undrawn cases (evals/README.md 7절)."""
import csv
import json
import sys

import pytest

from evals import run_evals as ev

DEV_ID, OTHER_ID = 'hal-2027-06-common-10', 'oos-korean-reading'


@pytest.fixture
def run(monkeypatch, tmp_path, capsys):
    all_cases = {c['id']: c for c in ev.load_jsonl(ev.EVALSET)}
    refused = {'status': 'QUESTION_ERROR', 'error_code': 'MISSING_ELEMENTS', 'reason': '요소가 하나뿐이다', 'solution_idea': None}
    stored = tmp_path / 'stored.json'
    stored.write_text(json.dumps({'run_id': 'test', 'outputs': {DEV_ID: refused, OTHER_ID: refused}}), encoding='utf-8')
    results = tmp_path / 'results'
    monkeypatch.setattr(ev, 'RESULTS', results)
    monkeypatch.setattr(ev, 'FIXTURES', tmp_path / 'fixtures')

    def go(other_split, *options):
        cases = [dict(all_cases[DEV_ID], split='dev'), dict(all_cases[OTHER_ID], split=other_split)]
        evalset = tmp_path / 'evalset.jsonl'
        evalset.write_text('\n'.join(json.dumps(c, ensure_ascii=False) for c in cases), encoding='utf-8')
        monkeypatch.setattr(sys, 'argv', ['run_evals', '--change', 'split 확인', '--evalset', str(evalset),
                                          '--stored', str(stored), *options])
        ev.main()
        printed = capsys.readouterr().out
        result = json.loads(next(results.glob('*.json')).read_text(encoding='utf-8'))
        with (results / 'history.csv').open(encoding='utf-8-sig', newline='') as f:
            history = list(csv.DictReader(f))
        return result, printed, history

    return go


def test_default_run_leaves_holdout_cases_out_of_every_record(run):
    result, printed, history = run('holdout')

    assert [c['id'] for c in result['cases']] == [DEV_ID]
    assert OTHER_ID not in json.dumps(result, ensure_ascii=False)
    assert OTHER_ID not in printed
    assert result['split'] == {'scored': 'dev', 'excluded': 1}
    assert history[-1]['split'] == 'dev'


def test_holdout_split_scores_only_holdout_and_says_so(run):
    result, printed, history = run('holdout', '--split', 'holdout')

    assert [c['id'] for c in result['cases']] == [OTHER_ID]
    assert DEV_ID not in printed
    assert result['split'] == {'scored': 'holdout', 'excluded': 1}
    assert history[-1]['split'] == 'holdout'


def test_holdout_run_without_holdout_cases_stops(run, capsys):
    with pytest.raises(SystemExit):
        run('dev', '--split', 'holdout')

    assert 'split=holdout' in capsys.readouterr().err


@pytest.mark.parametrize('options', [['--mode', 'live'], ['--mode', 'stored', '--live-missing']])
def test_model_run_refuses_cases_whose_split_was_never_drawn(run, capsys, options):
    with pytest.raises(SystemExit):
        run('unassigned', *options)

    assert OTHER_ID in capsys.readouterr().err


def test_stored_replay_of_an_undrawn_case_is_still_allowed(run):
    result, _, _ = run('unassigned')

    assert {c['id'] for c in result['cases']} == {DEV_ID, OTHER_ID}


@pytest.mark.parametrize('path', [ev.EVALSET, ev.ROOT / 'evals/evalset-images.jsonl'])
def test_labeled_cases_all_have_a_drawn_split(path):
    cases = ev.load_jsonl(path)

    assert {c['split'] for c in cases} <= {'dev', 'holdout', 'unassigned'}
    assert [c['id'] for c in cases if c['status'] == 'LABELED' and c['split'] == 'unassigned'] == []


def test_both_evalsets_agree_on_every_split():
    text = {c['id']: c['split'] for c in ev.load_jsonl(ev.EVALSET)}
    images = {c['id']: c['split'] for c in ev.load_jsonl(ev.ROOT / 'evals/evalset-images.jsonl')}

    assert text == images


def test_committed_history_rows_match_the_header_width():
    with (ev.ROOT / 'evals/results/history.csv').open(encoding='utf-8-sig', newline='') as f:
        reader = csv.reader(f)
        header = next(reader)
        assert header == list(ev.HISTORY_FIELDS)
        for row in reader:
            assert len(row) == len(header), f'history.csv line {reader.line_num}'
