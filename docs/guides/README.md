# 교수님 작성지침과 제공 예시

수업에서 받은 작성지침과 제공 예시 원본을 보관한다. 이 파일은 팀이 관리하는 보관 목록이며, 교수님이 제공한 [산출물 작성 지침과 루브릭](00_README.md)은 별도 원본으로 유지한다.

보관 확인일: 2026-12-02. 다운로드 폴더의 배포본과 저장소 파일의 내용을 대조했다.

## 작성지침

| 강의 | 보관한 원본 | 연결되는 팀 산출물 |
|---|---|---|
| 공통 | [00_README.md](00_README.md) | 산출물의 연결 구조, 표준 저장 위치, 지침 목록 |
| 02 | [도메인 발견·온톨로지 작성지침](강의02_도메인발견_온톨로지_작성지침.md) | `docs/research/interviews.md`, `docs/ontology.yaml` |
| 03 | [구조화 출력 작성지침](<강의03_구조화출력_작성지침 (1).md>) | `src/aleph/schemas/`, `src/aleph/prompts/parse_query.md` |
| 04 | [문제 정의·스펙·AGENTS 작성지침](<강의04_문제정의_스펙_AGENTS_작성지침 (1).md>) | `docs/PROBLEM.md`, `docs/SPEC.md`, `AGENTS.md`, `docs/spikes/` |
| 05 | [위임·검증·골든 테스트 작성지침](강의05_위임검증_골든테스트_작성지침.md) | `tests/harness/`, `tests/test_*_golden.py`, `docs/prompts/` |
| 06 | [아키텍처·RAG·도구 작성지침](강의06_아키텍처_RAG_도구_작성지침.md) | `docs/ARCHITECTURE.md`, `config/rag.yaml`, `src/aleph/tools/` |
| 07 | [Evals·정량 평가 작성지침](강의07_Evals_정량평가_작성지침.md) | `evals/EVAL_DESIGN.md`, `evals/evalset.jsonl`, `evals/judge_prompt.md`, `evals/results/` |
| 90 | [최종평가 준비지침](강의90_최종평가_준비지침.md) | `logs/trace.jsonl`, 실패·공격 케이스, 기준점·개선 회차, 위협 목록. 2026-12-09 기본 브랜치와 면담 기준 |

## 제공 예시

| 강의 | 보관한 원본 | 내용 |
|---|---|---|
| 03 | [강의03_parse_query.md](강의03_parse_query.md) | 공통 예제 단골의 파싱 프롬프트, 필드 매핑, 실패 모드 점검표 |
| 03 | [강의03_request_context.schema.json](강의03_request_context.schema.json) | 단골의 `RequestContext` JSON Schema |

제공 예시에 적힌 `src/dangol/` 경로와 도메인 용어는 수업 예제의 것이다. Aleph의 실행용 프롬프트와 스키마는 `src/aleph/prompts/`와 `src/aleph/schemas/`에 둔다.

## 원본 보관 현황

- 강의 02~07의 작성지침은 기존 저장소 파일과 다운로드 배포본의 내용이 같았다. 파일명 뒤의 `(1)`, `(2)`만 다른 동일 다운로드본은 중복 등록하지 않는다.
- 2026-12-02에 빠져 있던 강의 90 준비지침과 강의 03 제공 예시 두 파일을 내용 변경 없이 추가했다.
- 공통 원본의 목록에 언급된 다음 자료는 현재 다운로드 폴더와 작업 폴더에서 원본을 확보하지 못했다. 수업 배포본을 확보하면 이 목록과 함께 추가한다.

| 공통 원본에서 언급한 자료 | 보관 상태 |
|---|---|
| `산출물_지도.svg` | 원본 미확보 |
| 강의 03 구조화 출력 잘된 예(Markdown·JSON Schema, 빈방 도메인) | 원본 미확보 |
| 강의 03 구조화 출력 잘못된 예(Markdown·JSON Schema) | 원본 미확보 |
