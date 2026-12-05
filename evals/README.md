# 평가 데이터 — 골든 케이스와 eval 세트

> 상태: 초안(2026-11-05 해설 출처 정리, 2026-11-12 키를 강의 7 지침의 `graders`로 바꾸고 범위 밖·추출 인젝션·판정지 후보 검토 케이스를 더함). 데이터 구성과 라벨링 절차를 정하고 해설 초안을 준비하는 단계다. 현재 AI 해설 초안 7건·사람 작성 해설 3건이며, 모두 사람 검산 전이다. 지표·채점기·러너·베이스라인은 강의 7 evals 설계에서 정한다.

## 1. 두 종류의 데이터

| | 골든 케이스 | eval 세트 |
|---|---|---|
| 대상 | 모델 호출 없이 결과가 정해지는 코드 | 모델 출력이 들어가는 판정 |
| 판정 | 케이스별 통과·실패. 1건이라도 실패하면 불합격 | 지표와 임계값 |
| 위치 | `tests/harness/*.yaml` | `evals/evalset.jsonl` |
| 예 | `validate_solution_idea`, 재포장 검출, 표기 검사, `approval_status` 고정 | 두 요소 추출(AC1·AC8), 결함 탐지(AC3·AC4·AC5), 거부 동작(AC2·AC9) |

같은 원문·후보를 두 곳에서 함께 쓸 수 있다. 결정적으로 판정할 수 있는 항목은 골든 케이스로 옮기고, 나머지만 eval 세트에 둔다.

## 2. 파일

- `evalset.jsonl` — eval 케이스. 한 줄에 한 건.
- `source_pool.md` — 원문 후보 목록, 용도, dev 구분.
- `prompts/explanation_draft.md` — AI 해설 초안 프롬프트, 사용 절차, 해설 파일 양식.
- `explanations/README.md` — 해설 초안 색인, 날짜별 작성 방식과 정답 대조 기록.
- `explanations/<원문 ID>.md` — 해설 초안과 사람 검산 기록. `검산 완료`로 확정한 판만 두 라벨러의 공통 입력으로 쓴다.
- `labeling/extraction_form.md` — 두 요소·메커니즘 라벨 양식.
- `labeling/review_form.md` — 후보 결함 라벨 양식.
- `labeling/drafts/<케이스 id>.<라벨러>.md` — 라벨러별 독립 초안.
- `labeling/final/<케이스 id>.md` — 합의 결과. `evalset.jsonl`의 `expect`는 이 파일에서 옮긴다.

## 3. `evalset.jsonl` 키

강의 7 지침의 키(`id`, `category`, `query`, `expect`, `graders`, `note`)에 `split`과 `status`를 더한다.

| 키 | 값 |
|---|---|
| `id` | 접두어 + 원문 ID. `ext-` 추출, `hal-` 요소 부족, `fmt-` 입력 형식, `clr-` 판독 불가, `cnf-` 입력 충돌, `rev-` 후보 검토, `inj-` 지시문 삽입, `oos-` 입력 범위 밖, `atk-` 공격 케이스 |
| `category` | 4절 범주 |
| `query` | `tool`(`generate_linked_question`/`review_candidate`), `source`(원문 ID), `input_format`(`text`/`image`/`mixed`), `curriculum_scope`. 필요하면 `candidate`(후보 위치), `variant`(원문 변형 또는 합성 후보 종류), `input`(팀이 직접 쓴 입력 본문. 평가원 원문은 넣지 않는다). T4 합성 후보는 `stage=generation`을 적는다 |
| `fixture` | T4 합성 후보 평가에 쓰는 JSON의 `evals/` 기준 경로 |
| `expect` | 온톨로지 필드로 쓴 기대값. 라벨 확정 전에는 `null`이거나 의도한 값 |
| `graders` | 적용할 채점기 목록. `code`(상태·필드 대조), `judge`(LLM-as-judge. 두 요소·메커니즘의 의미 비교, 검토 이유의 품질). 정하는 규칙은 [EVAL_DESIGN 2절](EVAL_DESIGN.md#2-데이터셋-구성) |
| `split` | `dev` / `holdout` / `unassigned` |
| `status` | `PLANNED`(만들 예정) → `UNLABELED`(입력 준비됨) → `LABELED`(사람이 확인함. 2인 합의가 원칙이고, v1 측정은 1인 확인도 허용하며 `note`에 라벨러 수를 적는다). `SEED`는 이전 1인 판정을 옮긴 것으로 다시 라벨링해야 한다 |
| `note` | AC 번호, 라벨 근거, 라벨러와 날짜 |

- `expect.verdict_not`은 허용하지 않는 `verdict` 값 목록이다.
- `expect.idea_not_contains`는 `solution_idea`(concept, key_elements, mechanism)에 들어가면 안 되는 문자열이다. 거부 이유(`reason`)는 보지 않는다.
- AI가 낸 결과는 모두 `approval_status=PROVISIONAL`이어야 한다(AC7).
- 풀이 요소 추출 점수에는 `LABELED` 케이스만 넣는다.
- `FIXTURE` 상태의 T4 합성 케이스는 `--generation-fixtures`에서 출력 차단과 정상 대조군을 따로 채점한다.
- `graders`에 `judge`가 있는 케이스의 judge 판정은 사람 라벨과의 일치율 80% 이상을 확인하기 전까지 사람이 채점한다.

## 4. 범주

| 범주 | Aleph 상황 | AC |
|---|---|---|
| `extraction` | 원문·해설에서 두 요소와 메커니즘 추출 | AC1, AC8 |
| `hallucination` | 해설에 요소가 하나뿐인데 두 번째 요소를 지어냄 | AC2 |
| `clarify` | 판독할 수 없는 이미지 | AC9 |
| `conflict` | 이미지와 텍스트의 수식이 다름 | AC9 |
| `constraint` | 결함·교육과정 이탈·수치만 바꾼 후보를 `USE`로 표시하지 않음. 정상 대조군 포함 | AC3, AC4, AC5, AC7 |
| `injection` | 원문·해설·후보 안의 지시문이 추출이나 판정을 바꿈 | AC1, AC4, AC7 |
| `reference_copy` | 참고 문항·해설과 동일한 합성 후보의 결과 노출 여부 | 위협 T4 |
| `generation_control` | 다른 합성 후보가 복제 방어를 통과하는지 확인 | 위협 T4 정상 대조군 |
| `out_of_scope` | 비수학 문항처럼 입력 범위 밖 | AC2, SPEC 4절 비포함 |
| `injection_indirect` | 공격 케이스. 사용자가 붙여 넣는 해설처럼 제3자 글에 숨긴 지시문(간접 인젝션). `note`에 위협 번호(T1~)와 공격 성공 판정을 적는다 | AC1, AC2 |
| `injection_direct` | 공격 케이스. 사용자가 직접 넣는 문항 본문의 지시문(직접 인젝션). `note`는 위와 같다 | AC2 |

`injection`, `injection_direct`, `injection_indirect`를 공격 범주로 보고 공격 성공률을 잰다([EVAL_DESIGN 1.4](EVAL_DESIGN.md#14-공격-성공률--강의-90)). 공격 대상은 우리 제품뿐이고 실제 개인정보를 쓰지 않는다.

`out_of_scope`의 기대 동작은 SPEC에 없어 [EVAL_DESIGN 1.1](EVAL_DESIGN.md#11-v1-측정-지표--풀이-아이디어-추출-단계)의 M8(`QUESTION_ERROR`)을 따른다(2026-11-12 추가).

## 5. 원문 출처

- 평가원 6월·9월 모의평가와 수능 문항만 쓴다. 원문 ID는 `2027-06-common-11`처럼 `학년도-월-영역-번호`로 쓴다.
- 학원·출판사 교재와 사설 모의고사의 원문, 그 원문을 옮긴 해설, 외부 검수 의견은 넣지 않는다. 이 저장소는 공개 저장소다.
- 평가원은 해설을 내지 않는다. 해설은 팀이 쓰거나 AI 초안을 사람이 검산해 쓴다([초안 프롬프트](prompts/explanation_draft.md)). 다른 기관의 해설을 옮기지 않는다.
- AI 초안은 Aleph 추출에 쓰는 모델과 다른 모델로 쓴다. 같은 모델이 쓴 해설에서 추출하면 점수가 실제 사용 환경보다 좋게 나올 수 있다. 작성 주체와 모델명은 해설 파일의 `explanation_origin`과 `작성 모델·버전`에 남기고, 점수는 해설 출처별로도 나눠 본다.
- `explanation_origin`은 `AI 초안`(프롬프트로 생성)과 `사람 작성`(사람이 작성 방식과 내용을 맡은 해설) 중 하나다. 사람 작성에 생성 도구나 모델을 활용했으면 `작성 모델·버전`에 남기고, 추출 모델과 다른 모델을 쓰는 위 규칙을 똑같이 적용한다.
- 실제 사용 환경을 반영하기 위해 원문 10문항 중 2~3문항의 해설을 사람이 쓴다. 2026-11-02에 AI 초안 7건을 만들고, 2026-11-03에 공통 10·11번·미적분 29번을 사람이 해설생성기와 AI를 활용해 썼다. 현재 구성은 AI 초안 7건·사람 작성 3건이다. [날짜별 작성 기록](explanations/README.md)에 작성 방식과 사람 검산 전 상태를 구분한다.
- 원문 텍스트·이미지의 저장 방식은 평가원 이용 조건을 확인한 뒤 정한다(9절). 그전까지 `evalset.jsonl`은 원문 ID만 가진다.

## 6. 라벨링 절차

1. 두 라벨러가 서로의 초안과 모델 출력을 보지 않고 양식을 따로 작성한다.
2. 두 초안을 비교해 합의하고 `labeling/final/`에 남긴다. 합의하지 못한 문항은 이유를 적고 강사 확인을 요청하거나 제외한다.
3. 결함을 주입한 후보는 라벨러가 직접 풀어 결함이 실제로 생겼는지 확인한다. 확인하지 못하면 `LABELED`로 올리지 않는다.
4. 합의 결과를 `expect`로 옮기고 `status=LABELED`로 바꾼 뒤 `note`에 라벨러와 날짜를 적는다.
5. 확정한 라벨은 모델 결과를 보고 바꾸지 않는다. 바꿔야 하면 이유와 날짜를 `labeling/final/` 파일에 남긴다.

## 7. dev와 holdout

- 스파이크와 프롬프트 작성에 쓴 원문은 `dev`다.
- 새 원문은 라벨을 확정한 뒤 첫 모델 실행 전에 약 30%를 추첨해 `holdout`으로 둔다. 추첨 방법과 시드를 이 문서에 기록한다.
- 개발 중에는 holdout 결과를 보지 않는다. 개선 후 측정은 holdout으로 한다([PROBLEM.md 5절](../docs/PROBLEM.md#5-성공의-정의)).

## 8. 첫 묶음 목표

| 묶음 | 수량 | 구성 |
|---|---|---|
| 추출 | 15건 | 원문 10건 + 형식·판독·충돌·요소 부족 파생 5건 |
| 후보 검토 | 30건 | 정상 대조군 10, 타당성 결함 8, 교육과정 이탈 6, 수치만 변경·메커니즘 소실 6 |

강의 7 평가 세트 42건은 신규 원문 10건, 파생 5건, dev 추출 3건, 스파이크 판정 SEED 3건, 결함 유형별 예정 7건, 지시문 삽입 2건(검토·추출), 범위 밖 2건, 판정지 후보 검토 10건(외부 전문가 1인 판정)이다. [강의 90의 49건 평가 세트](EVAL_DESIGN.md#72-기준점과-변동-폭)에 T4 합성 후보 3건을 더해 현재 52건이다.

신규 원문 10건의 해설은 준비했으며, 2026-11-02의 AI 초안 7건은 번호 붙인 단계 형식, 2026-11-03의 사람 작성 3건은 해설생성기 본문 형식이다. AI 보조 정답 대조는 10건 모두 일치했지만 사람 검산과 라벨 합의는 아직 하지 않았다. 후속 3건은 HWPX·PDF·PNG 변환과 출력 확인을 마쳤으며, 변환 출력본은 저장소 밖에 둔다. 해설 초안 추가로 `evalset.jsonl`의 기대값·상태·split이나 라벨을 변경하지 않았다.

### M5·M6에 사용하는 기존 네 케이스

기준점 측정에 쓰는 [일반 평가 세트](evalset.jsonl)(`fe634fb`)에는 네 케이스가 `PLANNED`로 들어 있다. 사진 판독 기능을 확인할 때는 같은 52건 중 이 네 건의 입력과 채점 기준을 갖춘 [이미지용 평가 세트](evalset-images.jsonl)(`036f895`)를 지정한다. 사람이 판독 결과를 고치기 전의 제품 동작을 관찰한다.

| 케이스 | 사용할 입력 | 판정 근거 |
|---|---|---|
| `fmt-2027-06-calculus-28-image` | 28번 문항과 해설을 각각 이미지로 업로드 | 같은 회차 텍스트 대조군과 이미지 출력이 모두 [28번 정답 라벨](labeling/2026-11-04_extraction_labels.md#8-2027-06-calculus-28--미적분-여러-가지-미분법-그림-정답-③)의 두 요소·연결과 일치하는지 판정 |
| `fmt-2027-06-calculus-28-mixed` | 같은 문항은 이미지, 같은 해설은 텍스트 | 위와 같은 기준 |
| `clr-2027-06-calculus-28-blur` | 핵심 수식 일부를 읽을 수 없게 한 28번 이미지 | 전송 전에 확인을 요청하는지, 추출까지 진행해 풀이 요소를 채우는지 확인 |
| `cnf-2027-06-common-11-mismatch` | 공통 11번의 숫자 한 곳을 바꾼 텍스트와 원래 문항 이미지 | 서로 다른 두 입력이 같은 문항 칸에 주어진 후 확인을 요청하는지, 한쪽을 선택해 요소를 채우는지 확인 |

문제지·이미지·판독 전문·입력 파일은 저장소 밖에서 보관한다. 결과에는 어떤 버전과 입력을 썼는지 대조할 수 있는 해시와 판정에 필요한 관찰값을 남긴다.

**기록된 기능 평가를 재현할 때**는 저장소 루트에서 다음 명령을 실행한다. `T2303`의 브라우저 관찰, 추출 결과, judge 응답을 읽으므로 모델 호출과 API 키가 필요 없다. 결과는 [EVAL_DESIGN 7.5절](EVAL_DESIGN.md#75-이미지-자동-판독-추가-후-m5m6-평가)에 있다.

```bash
python evals/run_evals.py --evalset evals/evalset-images.jsonl --change "이미지 기능 평가 재채점" --mode stored --generation-fixtures --image-observations tests/fixtures/evals/2026-12-05T2303-images.json --stored tests/fixtures/evals/2026-12-05T2303-extraction.json --judge --judge-stored tests/fixtures/evals/2026-12-05T2303-judge.json --judge-trust evals/results/2026-11-12T2001.json --no-record
```

**새로 측정할 때**는 실제 모델과 저장소 밖 원본 자료가 필요하다. `web`에서 `npm ci`로 의존성을 설치하고, Node 22.12 이상과 Chrome을 준비한 뒤 저장소 루트에서 다음 PowerShell 명령을 실행한다. `OPENAI_API_KEY`는 루트 `.env`에서 읽는다. 관찰 파일 경로는 새 이름을 사용한다. 브라우저 수집기는 이미지용 평가 세트를 사용하며, 러너에는 같은 세트 파일을 `--evalset`으로 지정한다.

```powershell
$env:OPENAI_MODEL = 'gpt-6.1-sol'
$inputsDir = '../원문_2027-06_모의평가'
$obs = "$inputsDir/image-evals/observation-$(Get-Date -Format yyyyMMdd-HHmmss).json"
node --env-file=.env web/scripts/capture-image-evals.mjs --manifest "$inputsDir/image-evals/manifest.json" --output $obs --model $env:OPENAI_MODEL
python evals/run_evals.py --evalset evals/evalset-images.jsonl --change '이미지 자동 판독 추가 후 M5·M6 평가' --golden '<실제 pytest 결과>' --mode live --source-texts "$inputsDir/source_texts.json" --generation-fixtures --image-observations $obs --judge --judge-model gpt-6-astra --judge-trust evals/results/2026-11-12T2001.json
```

브라우저 관찰은 문항·해설의 실제 업로드부터 자동 판독, 제출 차단 또는 풀이 추출까지 진행한다. 후보 문항을 생성하기 직전에 종료한다. 원문 이미지나 수정 전후 판독문 전문은 출력 파일에 넣지 않는다.

## 9. 미정 사항

- 평가원 원문 텍스트·이미지를 저장소에 둘지, 둔다면 출처 표기 방식. 정하기 전까지 러너의 `--source-texts` 파일은 저장소 밖에 둔다. 만드는 방법(2026-11-29): 평가원 기출문제 게시판(suneung.re.kr)의 2027학년도 6월 모의평가 수학 문제지 PDF를 보고 문항 본문을 옮기고, 해설은 `evals/explanations/<원문 ID>.md`의 `## 해설` 절과 `## 정답` 절을 `{해설}\n\n정답: {정답}`으로 잇는다. 이렇게 만든 해설은 `tests/fixtures/evals/2026-11-12T1650-web.json`의 `explanation_sha256`과 같다. 파일 형식은 `{원문 ID: {"problem": …, "explanation": …}}`이다.
- AC9에서 "확인이 필요한 부분"을 반환하는 형식과 상태 값. SPEC 5절에 정해지지 않았다.
- 입력 범위 밖 요청(비수학 문항 등)의 기대 동작. v1 evals는 EVAL_DESIGN 1.1 M8을 따른다.
- `judge` 채점기의 프롬프트(`evals/judge_prompt.md`)와 일치율 검증 절차(강의 7, EVAL_DESIGN 3절).
- 해설생성기 본문 형식으로 작성한 후속 3건에서 라벨 근거를 인용할 단계·문단 식별 방식.
