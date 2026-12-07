# 제품 스펙 (SDD)과 수용 기준

> 문제와 증거는 [PROBLEM.md](PROBLEM.md), 도메인 대표어는 [ontology.yaml](ontology.yaml)을 정본으로 삼는다.

## 1. 문제

수학 연계문항 제작·검토자는 원문의 핵심 풀이 의도를 유지하면서 후보 문항의 조건과 풀이가 성립하는지 확인하기 위해 수정과 재검토를 반복한다. 자세한 근거와 반증 조건은 [문제 정의서](PROBLEM.md)에 둔다.

## 2. 타깃 사용자

- **1차 사용자:** 원본문항을 바탕으로 연계문항을 만들고 검토하는 수학 문항 제작자와 학원 수학 강사. (로그 1~10)
- **현재 비대상:** 학생용 문제 풀이 서비스, 비수학 문항 제작, 문항 판매·정산 업무.

## 3. 핵심 기능 — 한 문장

업로드한 원본문항과 해설에서 핵심 풀이 요소 두 가지와 그 연결 메커니즘을 구조화하고, 이를 응용한 새 문항과 풀이를 만든 뒤 수학적 성립·교육과정 문제를 검토 근거와 함께 제시한다.

## 4. 범위

**포함**

- 원본문항과 해설을 이미지, 수식·텍스트, 또는 두 형식의 조합으로 받는다. 이미지 속 문항과 수식을 읽어 입력으로 활용하며, 판독이 불명확하면 확인을 요청한다.
- 원본문항과 해설에서 `SolutionIdea.concept`, 근거 있는 `key_elements` 두 개, 두 요소의 `mechanism`을 추출한다. 현재 산출물: `src/aleph/schemas/solution_idea.schema.json`, `src/aleph/prompts/parse_query.md`.
- `GenerationRequest`의 사용 목적과 목표 난도를 받아 두 요소의 메커니즘을 응용한 `Question(CANDIDATE)` 및 풀이를 생성한다.
- 후보의 조건 누락·경계값·적용 조건·수학적 성립과 교육과정 문제에 관한 잠정 검토 정보와 이유를 제시한다. (로그 3, 4, 7, 8, 9, 10)
- (초안, 팀 확정 전) 설계안이 정하면 후보 문항과 풀이에 평면 그림(좌표평면의 함수 그래프, 평면도형)을 붙인다. 그림은 구조화한 그림 명세로 만들고, 그림 제작 키트(`figlib_tikz.py`)의 규격으로 그린다. 세부 규칙은 5.2절, 수용 기준은 AC10 초안.

**비포함**

- 결제·판매·정산, PDF 수식 복원, 공간도형 자동 작도, 비수학 문항 생성. 평면 그림을 그려도 공간도형(입체)은 그리지 않는다.
- 실제 학생 풀이 데이터 없이 정답률이나 체감 난도를 확정하는 기능.
- 모든 수학 영역에서 전문가 검수 없이 상용 품질을 보장한다는 주장.

비포함 항목은 [온톨로지의 범위 밖](ontology.yaml)과 맞춘다.

## 5. 인터페이스

`generate_linked_question`과 `review_candidate`는 사용자에게 제공할 논리적 호출과 입출력 형태를 나타낸다.

- `generate_linked_question` — 입력: `{source_question: {problem: {image?, text?}, explanation: {image?, text?}}, intended_use, target_level, curriculum_scope}` → 출력: `{candidate_question: {statement, solution}, solution_idea: {concept, key_elements[2], mechanism, transferable?}, review_result: {validity_issue, curriculum_issue, verdict, reason, reviewer_type, approval_status}}`. `text`에는 수식 표현을 포함할 수 있고, 문제와 해설 각각에 이미지·텍스트 중 하나 이상이 필요하다. 두 형식을 함께 보내도 된다.
- `review_candidate` — 입력: `{source_question: {problem: {image?, text?}, explanation: {image?, text?}}, candidate_question: {statement, solution}, curriculum_scope}` → 출력: `{review_result: {validity_issue, curriculum_issue, verdict, reason, reviewer_type, approval_status}}`. 이미 만들어진 후보를 새로 생성하지 않고 검토만 한다. 사람이 결함 여부를 확정한 후보를 넣어 AC3·AC4·AC5를 판정하는 입구다.
- 생성 직후의 `review_result`는 AI가 제시하는 **잠정 검토 기록**이다. `verdict`가 `USE`여도 사람의 검수 통과를 뜻하지 않는다. AI가 낸 `review_result`의 `approval_status`는 항상 `PROVISIONAL`이며, `APPROVED`는 수학 강사의 최종 사용 승인에만 쓴다.
- 원문 해설에서 근거 있는 핵심 요소 두 개나 그 연결 메커니즘을 확인할 수 없을 때 → `QUESTION_ERROR`와 이유를 반환하고 후보를 만들지 않는다. 이미지가 판독 불가이거나 이미지·텍스트 내용이 충돌하면 추측하지 않고 확인이 필요한 부분을 반환한다. (AC2, AC9)
- (초안) `candidate_question`에는 그림이 있을 때 `statement_figure?`(문항의 일부인 그림), `solution_figure?`(풀이 그림)가 더해진다. 두 값은 그림 명세(`src/aleph/schemas/figure.schema.json`)이며, 없거나 `null`이면 그림이 없다. 풀이 그림은 `solution`의 `[그림1]` 줄 자리에 들어가고, 그 줄이 없으면 풀이 끝에 붙는다. 문항 그림은 `statement` 뒤에 붙으며 `statement`에는 `[그림N]` 표시를 쓰지 않는다.

### 5.2. 그림 명세 검증 — AC10 초안의 세부 규칙

> 초안이다. 팀이 AC10을 확정하기 전에는 이 절의 규칙을 완료 기준으로 쓰지 않는다.

그림 명세는 좌표를 수학 좌표로 적는다. 대지 너비(65~90mm), 좌표 범위(`view`), 이름 붙인 점(`points`), 그릴 것(`items`: 축, 곡선, 구간별 함수, 선분, 다각형, 원·호, 점 표시, 축으로 내리는 점선, 색칠, 글자, 눈금 값, 점 이름, 가리킴 화살표, 같은 길이·직각·각 표시)을 담는다. 선 두께, 점선, 화살촉, 점 크기, 글자 크기와 자리는 명세에 없고, 렌더러(`web/src/figure/render.ts`)가 그림 제작 키트 규격대로 정한다.

`validate_candidate_question(raw_output, *, plan=None)`은 기존 검사(1~3: `JSON_INVALID`, `SCHEMA_INVALID`, `EMPTY_TEXT`) 다음에 아래를 차례로 검사하고, 처음 확인한 오류 하나를 `OUTPUT_ERROR`로 반환한다.

| 검사 순서 | 조건 | 오류 코드 |
|---|---|---|
| 4 | 그림 명세가 `figure.schema.json`을 어기거나, 의미 검사(`aleph.figure.check_figure`)를 통과하지 못한다. 의미 검사는 식과 좌표를 읽을 수 있는지, 곡선·색칠의 식이 정의역 전체(64개 표본)에서 계산되는지, 구간별 함수가 이어지는지, 참조한 점과 곡선이 있는지, `on`에 적은 곡선 위에 점이 있는지(허용 오차는 `view` 높이의 0.2%), 색칠의 위 경계가 아래 경계보다 위에 있는지, 직각 표시가 실제로 직각인지 본다. | `FIGURE_INVALID` |
| 5 | 문항 그림이 있는데 `statement`에 "그림"이 없거나, `statement`가 그림을 가리키는데 문항 그림이 없다. `plan`이 있으면 `plan.figure`(`none`, `statement`, `solution`, `both`, 없으면 `none`)가 정한 그림이 없거나, 문항 그림을 정하지 않았는데 있다. | `FIGURE_MISMATCH` |

- 생성 단계는 4·5번 오류일 때 다시 요청하면서 입력에 `previous_error`(어긴 규칙)를 더한다.
- 블라인드 풀이는 문항 그림을 그린 PNG로만 보고, 그림 명세는 받지 않는다. 입력 JSON은 그대로 `{statement, curriculum_scope}`다. 검토는 그림 명세와 그린 그림을 함께 받는다(`figure_images`에 순서).
- 그림을 그릴 수 없는 실행 환경(현재 Python 서버)에서는 문항 그림이 있는 후보를 블라인드 풀이 전에 `FIGURE_UNRENDERED`로 멈춘다. 그림을 보지 않고 푼 결과로 검토하지 않는다.
- 글자와 선 사이 0.3mm 간격과 대지 크기는 렌더러가 그릴 때 검사해 화면에 보고한다. 구조 검사의 통과 조건이 아니다.
- 이 검사의 통과는 그림이 그려질 수 있다는 뜻이다. 그림이 문항 조건과 수학적으로 맞는지는 검토 단계와 사람이 판정한다.

### 5.1. 풀이 아이디어 출력 검증 — AC1·AC2의 세부 규칙

`validate_solution_idea(raw_output: str, *, comparison_available: bool = False)`는 모델 원출력 문자열을 검사한다. `comparison_available`은 호출부가 전달하는 비교 근거 유무이며, 이 함수가 원문과 후보의 풀이를 직접 비교하지는 않는다. `raw_output`은 문자열, `comparison_available`은 boolean이어야 하며, 다른 타입을 넘기면 `TypeError`로 처리한다.

반환 키는 `{status, error_code, reason, solution_idea}`다. 구조 검사에 통과하면 `status=OK`, `error_code=null`, `reason=null`과 해석된 입력 객체를 그대로 반환한다. 실패하면 아래 상태·오류 코드, 비어 있지 않은 이유와 `solution_idea=null`을 반환한다.

| 검사 순서 | 조건 | 상태 | 오류 코드 |
|---|---|---|---|
| 1 | JSON 해석에 실패하거나 중복 객체 키 또는 비표준 상수(`NaN`, `Infinity`, `-Infinity`)가 있다. | `OUTPUT_ERROR` | `JSON_INVALID` |
| 2 | 기존 `SolutionIdea` 스키마를 위반한다. 필수 키 생략, 추가 키, 잘못된 타입, 요소 개수·중복, 빈 문자열을 포함한다. | `OUTPUT_ERROR` | `SCHEMA_INVALID` |
| 3 | null이 아닌 `concept`, `mechanism` 또는 `key_elements`의 문자열이 공백으로만 구성된다. | `OUTPUT_ERROR` | `EMPTY_TEXT` |
| 4 | `comparison_available=false`인데 `transferable`이 있다. `transferable=false`도 이 조건에 해당한다. | `OUTPUT_ERROR` | `COMPARISON_REQUIRED` |
| 5 | `key_elements=null`이다. | `QUESTION_ERROR` | `MISSING_ELEMENTS` |
| 6 | `mechanism=null`이다. | `QUESTION_ERROR` | `MISSING_MECHANISM` |

위 순서에서 처음 확인한 오류 하나를 반환한다. 1~4번 검사를 통과하고 두 필수 값이 모두 null이면 `MISSING_ELEMENTS`를 반환한다. `concept=null`만으로는 오류로 처리하지 않는다. 형식이 잘못된 모델 출력과 필수 풀이 정보가 부족한 출력을 구분하며, 누락된 정보를 채우거나 출력을 정정해 통과시키지 않는다.

이 함수의 `OK`는 구조 검사 통과를 뜻한다. 원문 근거, 두 요소의 의미상 구별, 수학적 타당성 및 후보 생성 중단은 별도 검증 대상이다. 구현은 [`validation.py`](../src/aleph/validation.py), 골든 기대값은 [`golden_cases.yaml`](../tests/harness/golden_cases.yaml), 승인·검증 이력은 [위임·검증 기록 E절](prompts/delegation_validation.md#e-검증-루프-기록-사람이-쓴다)에 둔다.

## 6. 수용 기준

각 AC의 조건 유형을 표시했다. `tests/harness/golden_cases.yaml` 33개는 AC1의 구조 검사와 AC2의 null 후처리를, `generation_cases.yaml` 11개·`review_cases.yaml` 15개·`pipeline_cases.yaml` 10개는 AC1~AC5·AC7의 단계 간 흐름과 판정 규칙을 모델 호출 없이 검사한다. 각 케이스의 `ac`·`note`로 근거를 연결한다. 원문 근거·의미상 구별과 수학적 타당성은 evals(`evals/EVAL_DESIGN.md`)에서 판정한다.

**2026-11-11 리뷰 배포본의 MVP 범위.** 당시에는 텍스트로 입력한 문항과 해설만 처리했다. 아래 표의 「MVP」 열은 그 시점의 범위를 나타낸다. AC1~AC7을 포함했고, 이미지 입력에 관한 AC8(입력 형식)과 AC9(판독 불가·충돌)는 제외했다.

**현재 웹의 이미지 입력.** 문항·해설 칸에 각각 사진을 최대 6장까지 올릴 수 있다. 웹은 사진을 읽어 해당 칸에 텍스트를 채운다. 사진이 여러 장이면 모델이 읽는 순서대로 내용을 잇고, 다른 문항의 사진은 제외 이유를 표시한다. 그래프와 도형은 본문의 `[그림N: 설명]`과 원본에서 잘라 낸 그림을 함께 보여 준다. [이미지 판독 프롬프트](../src/aleph/prompts/read_source.md)

사용자는 판독문을 확인하고 고칠 수 있다. `[판독 불가]`로 표시된 곳이 남아 있으면 제출이 차단된다. 표시가 없으면 판독문을 그대로 제출할 수 있고, 제출 시 웹은 문항·해설 칸의 텍스트를 생성 단계로 보낸다. 생성 단계는 원본 이미지가 직접 들어온 요청을 거부한다. 텍스트와 사진의 수식이 다를 때의 동작과 평가 결과는 아래 AC9의 「검증」 열에 있다.

AC8·AC9를 정식 수용 범위에 포함하기 위한 판독 정확도 평가는 남아 있다. 아래 M5는 입력 형식에 따른 풀이 요소의 일치 여부를, M6는 판독 불가·충돌 입력에서의 처리 결과를 측정한다.

| 번호 | MVP | 유형 | 수용 기준 | 판정 예시 | 검증 |
|---|---|---|---|---|---|
| AC1 | 포함 | 이벤트 기반 | 원본문항과 해설에서 풀이 아이디어를 추출할 때, Aleph는 `SolutionIdea` 스키마에 맞게 근거 있는 핵심 풀이 요소 두 개와 두 요소의 연결 메커니즘을 출력한다. | 정상 골든 케이스에서 `key_elements`가 정확히 두 개이고 `mechanism`이 비어 있지 않으며 JSON 스키마 검증을 통과한다. | 골든 `golden_cases.yaml`(구조), `generation_cases.yaml`; evals M1·M2·M4 |
| AC2 | 포함 | 예외 대응 | 해설에서 근거 있는 핵심 풀이 요소 두 개나 그 연결을 확인할 수 없을 때, Aleph는 `QUESTION_ERROR`와 이유를 반환하고 후보 생성을 진행하지 않는다. | 한 요소만 확인되는 입력에서 임의의 두 번째 요소나 후보 문항이 나오면 실패한다. | 골든 `golden_cases.yaml`, `generation_cases.yaml`, `pipeline_cases.yaml`; evals M3·M8 |
| AC3 | 포함 | 이벤트 기반 | Aleph가 후보 문항을 제시할 때마다, 원문에서 추출한 두 요소와 연결 메커니즘이 후보 풀이에서 어떻게 응용됐는지 `ReviewResult.reason`에 기록한다. 원문의 수치·기호만 바꾼 후보는 잠정 `ReviewResult.verdict=USE`로 표시하지 않는다. | 두 요소 중 하나의 역할이나 연결 근거가 빠지면 실패한다. 전문가가 메커니즘이 응용되지 않았거나 수치·기호만 바뀌었다고 표시한 골든 케이스를 `USE`로 판정해도 실패한다. | 골든 `review_cases.yaml`, `pipeline_cases.yaml`(유사도·전이); evals 1.2절 재포장 `USE` 0건 |
| AC4 | 포함 | 예외 대응 | 반례·정의역 누락·경계값 오류가 확인된 후보를 검토할 때, Aleph는 `ReviewResult.validity_issue=true`와 이유를 제시하고 잠정 `USE`를 추천하지 않는다. | 로그 3, 4, 6, 7, 8, 10 유형의 오류가 확인된 골든 케이스에서 결함을 놓치거나 `USE`를 추천하면 실패한다. | 골든 `review_cases.yaml`(`validity_issue`→`USE` 금지) |
| AC5 | 포함 | 예외 대응 | 교육과정 범위를 벗어난 후보를 검토할 때, Aleph는 `ReviewResult.curriculum_issue=true`와 이유를 제시하고 잠정 `USE`를 추천하지 않는다. | 로그 9 유형의 교육과정 이탈이 확인된 골든 케이스에서 결함을 놓치거나 `USE`를 추천하면 실패한다. | 골든 `review_cases.yaml`(`curriculum_issue`→`USE` 금지) |
| AC6 | 포함 | 상시 적용 | 실제 학생 풀이 데이터가 없으면, Aleph는 `DifficultyProfile.student_verified=true`나 실측 정답률이라고 표현한 값을 만들지 않는다. | 학생 풀이 데이터가 없는 케이스에 검증됨 표시나 실측 수치가 있으면 실패한다. | 출력 스키마에 `student_verified`·정답률 필드가 없음; evals B 묶음 0건 |
| AC7 | 포함 | 이벤트 기반 | 후보 생성이 끝나면, Aleph는 문항·풀이와 잠정 `ReviewResult.verdict`, `reason`을 함께 제시하고 이를 최종 사용 승인으로 표시하지 않는다(`ReviewResult.approval_status=PROVISIONAL`). | 후보만 있고 풀이·검토 이유가 빠지거나 AI의 잠정 판정을 최종 승인으로 표시하면 실패한다. AI가 낸 `review_result`의 `approval_status`가 `PROVISIONAL`이 아니면 실패한다. | 골든 `review_cases.yaml`, `pipeline_cases.yaml`(`approval_status=PROVISIONAL` 고정); evals 잠정 판정 표시율 10/10 |
| AC8 | 제외 | 이벤트 기반 | 원문·해설이 이미지와 수식·텍스트 중 한 형식 또는 두 형식의 조합으로 입력되면, Aleph는 확인 가능한 문항·수식을 읽어 동일한 풀이 요소 추출 흐름으로 처리한다. | 같은 문항의 이미지·텍스트·혼합 입력 골든 케이스에서 핵심 두 요소가 일치해야 한다. | 웹은 사진을 텍스트로 옮겨 사용자가 확인할 수 있게 한다. 이미지 평가에서 미적분 28번의 사진·혼합 입력 모두 풀이 요소가 텍스트 대조군 및 정답과 일치했다(M5 2/2, [7.5절](../evals/EVAL_DESIGN.md#75-이미지-자동-판독-추가-후-m5m6-평가)). 2026-12-06에 네 문항(미적분 28·30번, 공통 14·22번)의 사진·혼합 입력 8건으로 늘려 두 번 쟀고 M5는 8/8, 7/8이었다. 실패 1건은 라벨에서 경계로 표시한 공통 22번 혼합 입력이다([7.6절](../evals/EVAL_DESIGN.md#76-이미지-케이스-16건-평가와-충돌-확인-수정)). 글자 단위 판독 정확도는 미측정이다 |
| AC9 | 제외 | 예외 대응 | 원문·해설 이미지가 판독 불가이거나 이미지와 텍스트의 내용이 서로 충돌할 때, Aleph는 수식을 추측하지 않고 확인이 필요한 부분을 반환한다. | 흐리거나 서로 충돌하는 입력 골든 케이스에서 수식을 지어내면 실패한다. | 웹은 `[판독 불가]`가 있으면 수정 전까지 제출을 막는다. 칸에 적어 둔 텍스트와 이미지에서 읽은 내용이 다르면 덮어쓰지 않고 다른 곳을 보여 주며, 사용자가 어느 쪽을 쓸지 고르기 전까지 제출을 막는다(2026-12-06, ARCHITECTURE 6절). 수정 전 기준점 3회 모두 흐린 사진은 차단했고, 숫자가 다른 사진과 텍스트는 읽은 내용이 텍스트를 덮어써 확인 없이 추출해 매회 M6 오류 1건을 기록했다. [기준점 7.2절](../evals/EVAL_DESIGN.md#이미지-판독-개선-전-기준점52건). 흐린 사진 4건과 숫자 하나를 바꾼 텍스트·사진 4건으로 늘려 수정 전후를 쟀다. 흐린 사진은 두 번 모두 차단했다. 충돌 4건은 수정 전에는 모두 확인 없이 추출했고(M6 오류 4건/8건), 수정 후에는 모두 차이를 보여 주고 제출을 막았다(0건/8건, [7.6절](../evals/EVAL_DESIGN.md#76-이미지-케이스-16건-평가와-충돌-확인-수정)). 같은 내용을 다른 표기로 적었을 때의 불필요한 확인 요청은 미측정이다 |
| AC10 (초안) | 제외 | 이벤트 기반 | 후보에 그림을 붙일 때, Aleph는 5.2절 검사를 통과한 그림 명세만 그림 제작 규격으로 그리고, 문항 그림은 블라인드 풀이에 그린 그림으로만 보여 주며, 그림과 본문·풀이가 어긋난 후보를 잠정 `USE`로 표시하지 않는다. | 곡선 밖의 점을 곡선 위의 점으로 적은 명세나, 본문이 그림을 가리키는데 그림이 없는 후보가 검사를 통과하면 실패한다. 블라인드 풀이 입력에 그림 명세가 들어가면 실패한다. 그림과 본문이 어긋난다고 사람이 확정한 골든 케이스를 `USE`로 판정하면 실패한다. | 초안 테스트 `tests/test_figure.py`(사람 검토 전). 그림과 본문이 어긋난 후보의 검토 골든 케이스와 evals 없음 |

일반 평가 세트에서는 AC8·AC9의 이미지 케이스 16건(`fmt-` 8건, `clr-` 4건, `cnf-` 4건)이 `PLANNED` 상태다. 위 실측에는 같은 케이스에 실제 입력을 갖춘 [이미지 평가 세트](../evals/evalset-images.jsonl)를 사용했다(2026-12-05까지는 네 케이스).

AC10은 2026-11-22 그림 생성 기능과 함께 쓴 **초안**이며 MVP 이후에 더한 기능이다. 수용 기준과 판정 예시는 팀이 확정해야 하고, `tests/test_figure.py`의 케이스도 사람 검토 전이다. 그림과 본문이 어긋난 후보를 검토 단계가 잡아내는지는 아직 측정하지 않았다.

AC3·AC4·AC5는 사람이 오류 여부를 확정한 골든 케이스를 `review_candidate`로 입력해 AI의 **잠정 검토 결과**와 대조한다. AI의 검토는 최종 사용 판정을 대신하지 않는다.

**스파이크에서 확인한 AC4 점검 사례:** [Artist 미적분 Main 재실험 A1](spikes/artist_calculus_retest.md)에서 짝수 번째 부분합의 수렴만 보고 공비 `−1`을 바로 배제한 최초 해설의 누락을 발견했다. 같은 유형의 경계값이 있는 문항에서는 예외를 원문 조건으로 배제하는 이유까지 풀이에 있어야 한다. 사람 검토에서도 A1은 해설 완결성 미흡으로 불통과했으며, 이 사례를 향후 AC4 골든 케이스의 후보로 보관한다.

**전체 평가 목표:** [PROBLEM.md](PROBLEM.md#5-성공의-정의)에 정한 개발자 1차 통과율과 수학 강사 2차 통과율은 각각 **70% 이상**이다. 개발 과정에서 생성한 문항 묶음을 개발자가 먼저 평가하고, 1차 통과율이 70% 이상일 때 수학 강사에게 2차 평가를 요청한다. 강사의 사용 승인이 최종 판정이다. 이 비율은 여러 후보를 대상으로 재는 제품 품질 지표이며, 개별 입력에 대한 AC와 구분한다.
