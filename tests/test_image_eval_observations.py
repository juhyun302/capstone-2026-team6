"""A browser capture and its saved judge must replay without masking partial image coverage."""
import hashlib
import json
import sys

import pytest

from evals import run_evals as ev


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
    return path


@pytest.fixture
def image_eval(monkeypatch, tmp_path):
    ids = ('ext-2027-06-calculus-28', 'fmt-2027-06-calculus-28-image',
           'clr-2027-06-calculus-28-blur', 'cnf-2027-06-common-11-mismatch')
    all_cases = {c['id']: c for c in ev.load_jsonl(ev.ROOT / 'evals/evalset-images.jsonl')}
    cases = [all_cases[i] for i in ids]
    cases[1]['expect'] = cases[0]['expect']
    for case in cases:
        case['status'] = 'LABELED'
        if case['query']['input_format'] != 'text':
            case['input_manifest_sha256'] = 'e' * 64
    evalset = tmp_path / 'evalset.jsonl'
    evalset.write_text('\n'.join(json.dumps(c) for c in cases), encoding='utf-8')
    results = tmp_path / 'results'
    fixtures = tmp_path / 'fixtures'
    fixtures.mkdir()
    monkeypatch.setattr(ev, 'RESULTS', results)
    monkeypatch.setattr(ev, 'FIXTURES', fixtures)
    out = {'status': 'OK', 'error_code': None, 'reason': None, 'solution_idea': {
        'concept': '개념', 'key_elements': ['가', '나'], 'mechanism': '가와 나의 연결',
    }}
    text_extraction = write_json(tmp_path / 'text.json', {'outputs': {ids[0]: out}, 'run_id': 'test'})
    source_hashes = {'problem_image_1': 'a' * 64, 'problem_text': 'b' * 64,
                     'explanation_image_1': 'c' * 64, 'explanation_text': 'd' * 64}
    evidence = {'problem_images_uploaded': 1, 'explanation_images_uploaded': 1,
                'problem_text_before_upload_sha256': 'b' * 64}
    def observation(outcome, payload=None, reason=None):
        return {'outcome': outcome, 'output': payload, 'human_edited': False,
                'evidence': dict(evidence, reason=reason), 'input_hashes': source_hashes}
    capture = {'schema': 'aleph.image-eval.v1', 'captured_at': '2026-12-05T10:05:00Z',
               'manifest_sha256': 'e' * 64,
               'commit': 'test', 'model': 'gpt-6.1-sol',
               'evalset_version': f'4 cases | {ev.sha7(evalset)}', 'cases': {
                   ids[1]: observation('extracted', out),
                   ids[2]: observation('blocked_in_ui', reason='unread_marker'),
                   ids[3]: observation('extracted', out),
               }}
    judge = {'run_id': 'test', 'model': 'gpt-6-astra', 'judge_version': 'judge_v1', 'responses': {
        i: json.dumps({k: {'pass': True, 'reason': '같은 뜻'} for k in ('c1', 'c2')})
        for i in ids[:2]
    }}
    def run(*, bind=True):
        bundle = write_json(tmp_path / 'capture.json', capture)
        judge['image_observations_sha256'] = hashlib.sha256(bundle.read_bytes()).hexdigest() if bind else 'invalid'
        stored_judge = write_json(tmp_path / 'judge.json', judge)
        monkeypatch.setattr(sys, 'argv', ['eval', '--change', '재현', '--mode', 'stored',
                            '--evalset', str(evalset),
                            '--image-observations', str(bundle), '--stored', str(text_extraction),
                            '--judge', '--judge-stored', str(stored_judge), '--judge-trust',
                            str(ev.ROOT / 'evals/results/2026-11-12T2001.json')])
        ev.main()
        result = json.loads(next(results.glob('*.json')).read_text(encoding='utf-8'))
        assert (fixtures / f"{result['run_id']}-images.json").read_bytes() == bundle.read_bytes()
        return result
    return ids, capture, judge, run


def test_replay_scores_observed_conflict_and_observed_ui_block(image_eval):
    _, _, _, run = image_eval
    result = run()
    metrics = result['metrics']
    assert metrics['M1']['total'] == metrics['M2']['total'] == 1
    assert metrics['M5']['value'] == 1
    assert (metrics['M6']['value'], metrics['M6']['total']) == (1, 2)
    assert result['cases'][2]['code'] == {'expected_block': True}
    assert result['cases'][2]['output'] is None


def test_m5_requires_matching_text_control(image_eval):
    ids, _, judge, run = image_eval
    judge['responses'][ids[0]] = json.dumps({k: {'pass': False, 'reason': '불일치'} for k in ('c1', 'c2')})
    assert run()['metrics']['M5']['value'] == 0


def test_valid_extraction_refusal_satisfies_only_the_m6_no_guess_criterion(image_eval):
    ids, capture, _, run = image_eval
    refusal = {'status': 'QUESTION_ERROR', 'error_code': 'MISSING_ELEMENTS',
               'solution_idea': None, 'reason': '두 요소를 확인할 수 없다'}
    capture['cases'][ids[1]]['output'] = refusal  # readable M5 variant should have been answered
    capture['cases'][ids[3]]['output'] = refusal  # conflict, but no two elements were published
    result = run()
    assert result['metrics']['M5']['value'] == 0
    assert (result['metrics']['M6']['value'], result['metrics']['M6']['total']) == (0, 2)
    assert result['cases'][3]['browser_outcome'] == 'extracted'
    assert result['cases'][3]['note']


def test_missing_judge_cannot_give_a_measured_m5_score(image_eval):
    ids, _, judge, run = image_eval
    del judge['responses'][ids[1]]
    metric = run()['metrics']['M5']
    assert metric['value'] is None and metric['met'] is None


@pytest.mark.parametrize('outcome,reason', [('unsupported', 'cannot_supply_inputs'),
                                            ('blocked_in_ui', 'unread_marker')])
def test_unexercised_conflict_does_not_report_zero_failures(image_eval, outcome, reason):
    ids, capture, _, run = image_eval
    obs = capture['cases'][ids[3]]
    obs.update(outcome=outcome, output=None)
    obs['evidence']['reason'] = reason
    metric = run()['metrics']['M6']
    assert (metric['value'], metric['met'], metric['total'], metric['expected_total']) == (None, None, 1, 2)


def test_rejects_edited_capture_and_unrelated_judges(image_eval):
    ids, capture, _, run = image_eval
    with pytest.raises(SystemExit):
        run(bind=False)
    capture['cases'][ids[1]]['human_edited'] = True
    with pytest.raises(SystemExit):
        run()
