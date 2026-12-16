# 작업 목록 — ② 정확도·일관성·비용 평가

SPEC: docs/SPEC.md · ① 작업 기록: docs/archive/TASKS-1-text-to-sql.md (T1~T19)
순서: 채점 규칙(순수 함수) → 평가 실행 → 리포트 집계 → 정답 세트 40개(사용자 승인) → 실제 Claude로 기준점·비교 → 분석·문서
자동 테스트는 가짜 LLM만 쓴다. 실제 Claude 호출은 T31·T32에서만 하고, 시작 전에 예상 비용을 사용자에게 알리고 승인을 받는다. T31부터 T33이 끝날 때까지 개발 DB에 적재하지 않는다(세 리포트의 데이터가 같아야 비교할 수 있다).

## PR 1: feat/eval-scoring — 채점 규칙
- [x] T20 R14 실행 결과 비교 `src/eval/compare.ts` (`compareResults`) — 끝 조건: R14 검증 칸의 `compareResults` 단위 테스트 전부(컬럼명·순서 다름, 여분·부족 컬럼, 행 수, 정수 정답 2025↔2026·1000↔1004 → 틀림, 소수 정답 0.4%·0.6% 경계, 소수 정답과 반올림한 생성 값, 날짜·시각 문자열, `ordered`, 중복 행) 통과, `./check.sh` 통과
  - 메모: 컬럼 대응은 정답 컬럼마다 생성 컬럼 후보를 고르는 전수 탐색으로 한다(컬럼이 보통 5개 안이라 충분하다). 후보는 정렬한 값 목록이 같은 컬럼으로 먼저 좁힌다. 정수·소수 구분은 정답 값 쪽만 본다(JS 정수 또는 소수점 없는 숫자 문자열이면 정수).
  - 메모: 행 대응(비순서)은 탐욕 매칭이다. 오차 범위 값이 여러 행에 겹쳐 오판이 나오면 이분 매칭으로 바꾼다.
- [x] T21 R15·R14 답변 숫자 일치 `src/eval/answer-numbers.ts` (`matchAnswerNumbers`)와 턴 상태 `gradeTurn`(compare.ts) — 끝 조건: R15 검증 칸의 단위 테스트 전부(형식별 뽑기·만원 변환, 빼는 숫자, `15억`·`16억` 반올림 경계, `%`와 비율, `unmatched`·`matched: false`, 숫자 없는 답 → `matched: null`)와 R14의 `gradeTurn` 단위 테스트 전부(답할 수 있는 턴의 안내 응답 → `wrong` / 답할 수 없음: 안내 응답 → `correct`, 그 밖(0행 + 숫자 없는 단정, `[{ count: 0 }]` + 「데이터가 없습니다」, 값이 있는 행) → 모두 `review`) 통과, `./check.sh` 통과
  - 메모: SPEC의 빼는 숫자 목록만 따랐다. 그래서 국평 답변의 「(84 이상 85 미만)」에서 85가 `unmatched`로 잡혀 국평 답이 대부분 `matched: false`가 될 수 있다. T31 결과를 보고 면적 범위를 뺄지 정한다.
- [x] T22 R17 비용 계산 `src/eval/pricing.ts` (`costOf`) — 단가는 공식 가격표(claude-api 스킬 또는 문서)에서 Haiku 5.5·Sonnet 5.5 값을 옮기고 출처 날짜를 주석에 적는다. 끝 조건: 토큰 4종 → 비용 단위 테스트, 단가 없는 모델 → 오류 단위 테스트 통과, `./check.sh` 통과
- [x] T35 R14 시각 값(`Date`) 비교 `compare.ts` — `date_trunc`는 timestamptz라 pg가 JS `Date`로 준다. 지금은 `String(Date)`로 비교해 같은 달도 `wrong`이 되고, JSON을 거친 다시 채점(ISO 문자열)과 판정이 갈린다. 끝 조건: 정답 `Date` ↔ 생성 `"2026-01-01"` → 맞음, 정답 `"2026-01-01"` ↔ 생성 `Date` → 맞음, `Date`와 그 `toISOString()` 결과의 판정이 같음 단위 테스트 통과, `./check.sh` 통과
  - 메모: `Date`는 `toISOString()`의 앞 10글자로 맞춘다. 개발·테스트 DB 시간대가 UTC(`show timezone` = Etc/UTC)라 하루 밀리지 않는다.
- [x] T36 R15 답변 숫자 뽑기 보정 `answer-numbers.ts` — 검토 지적 두 가지와 주석 정리. 끝 조건: 질문 「최근 3개월 …」 + 답변 「3억 2,000만 원」 → `numbers: [32000]`(질문 숫자는 「억」 앞 숫자만이 아니라 뽑은 값 전체로 비교해 금액이 통째로 빠지지 않음), 「1~6월」·「1~3일」의 범위 앞 숫자도 `N월`·`N일`로 빠짐, `%` 비율이 다르면 `matched: false` 단위 테스트 통과, `answer-numbers.ts`·`pricing.ts` 주석의 요구사항 번호 삭제, `./check.sh` 통과
  - 메모: 검토에서 나온 사소한 두 가지는 고치지 않는다. 「2025-03」 같은 날짜 표기의 03이 뽑히는 것은 T31 결과를 보고 정한다. 같은 컬럼에 JS 정수와 소수가 섞인 float8 결과를 미리 거르는 단계가 틀리게 보는 것은 numeric 결과(문자열)에서는 생기지 않아 드물다.
- [x] T37 R14 시간대 없는 timestamp를 문자열로 받기 `db/database.module.ts`·`compare.ts` — pg는 `timestamp`(시간대 없음)를 Node 로컬 시간대(KST)로 읽어, `2026-01-01 00:00:00`이 `2025-12-31T15:00Z`가 되어 채점에서 하루 밀린다. date처럼 문자열 그대로 받는다(앱 전체 적용, API 응답의 timestamp 컬럼도 `2026-01-01 00:00:00` 모양이 된다). 끝 조건: e2e(`select '2026-01-01'::timestamp` → 문자열 `2026-01-01 00:00:00`), 단위(`2026-01-01 00:00:00` ↔ `2026-01-01` → 맞음) 통과, `./check.sh` 통과
  - 메모: timestamptz는 그대로 Date다. DB 시간대가 UTC라 자정 값은 `toISOString()` 앞 10글자로 맞다.
- [x] T38 R15 범위 앞 숫자를 다른 빼는 단위에도 적용 `answer-numbers.ts` — 「1~3개월」·「59~84㎡」·「10~20층」의 앞 숫자가 뽑힌다. 끝 조건: 빼는 단위 전부(개월·개구·월·일·㎡·평·층)의 범위 앞 숫자가 빠지는 단위 테스트 통과, `./check.sh` 통과
- [x] T39 R14·R15 세 번째 검토 지적 정리 — 끝 조건: 「5~10년」의 5가 빠짐(범위 단위에 `년` 추가), `'2026-01-01 ~ 2026-03-31'`처럼 날짜로 시작하는 일반 문자열은 앞 10글자로 자르지 않음(시각이 붙은 모양만 날짜로 봄), `'2026-01-02 00:00:00'` ↔ `'2026-01-01'` → 틀림 단위 테스트 통과, SPEC R14 날짜 예시에 `2026-01-01 00:00:00` 추가, `./check.sh` 통과
  - 메모: 배열 타입(`timestamp[]`·`date[]`)은 여전히 Date 배열로 온다. `array_agg` 결과를 정답으로 쓰는 케이스가 생기면 그때 파서를 더한다.

## PR 2: feat/eval-runner — 평가 실행
- [ ] T23 R13 `ChatService.ask(id, question, now?)` 날짜 주입 — 끝 조건: `now`를 넘기면 LLM에 간 system 날짜 블록이 그 날짜 / 넘기지 않으면 현재 날짜인 단위 테스트 통과, 기존 재생 e2e 그대로 통과, `./check.sh` 통과
- [ ] T24 R12 정답 세트 형식 `src/eval/cases.ts` (`parseCases`)와 e2e용 작은 세트 `test/fixtures/eval/cases.json` — 끝 조건: 단위 테스트(id 중복·모르는 유형·빈 turns·답할 수 없음에 `goldSql` 있음·다른 유형에 `goldSql` 없음 → 오류 / `goldSql`이 `SqlGuard` 거부 → 오류 / 정상 세트 통과) 통과, `./check.sh` 통과
  - 메모: 유형별 개수(40개 구성) 검사는 실제 세트가 생기는 T29에서 `eval/cases.json`에만 건다. e2e용 세트는 테스트 DB 샘플 데이터(4개구 × 2024-12~2026-11) 기준으로 쓴다.
- [ ] T25 R16·R17 평가 명령 `src/eval/eval.command.ts` (`runEval`, `MeteredLlmClient`, 동시 실행 풀, 비용 한도, 리포트 JSON) — `package.json`에 `eval` 스크립트, `.prettierignore`에 `eval/reports/`. 끝 조건: R16 검증 칸의 e2e(턴 기록 4개·`correct`/`wrong`, 호출 수 3·실패 수 1, 후속 질문 이력, 첫 턴 예외 → `error`·다음 턴 `skipped`, 날짜 블록, 리포트에 케이스 스냅샷·정답 결과·생성 `rows`, `--concurrency 4`에서 턴마다 자기 케이스의 호출 수·사용량, 평가 도중 금액 한 행 변경 → `dataChanged: true`·exit 1)와 R17의 e2e(`--max-cost 0.01`: `--concurrency 1` → 반복 1개, `--concurrency 2` → 반복 2개만·세 번째 시작 안 함, 둘 다 `stoppedEarly: true`·exit 1 / 단가 없는 모델 → LLM 호출 0번·exit 1) 통과, `./check.sh` 통과
  - 메모: 순서대로 응답하는 `ScriptedLlmClient`를 쓰는 e2e는 `--concurrency 1`로 돈다. 동시 실행 e2e는 마지막 user 메시지를 보고 응답을 고르는 작은 가짜를 테스트 파일 안에 둔다. 리포트 경로는 deps로 받아 e2e가 임시 폴더에 쓰게 한다. 데이터 지문은 앱 DB(`DATABASE_URL`)로 읽는다.
- [ ] T26 R12 `eval --check-gold` — 끝 조건: e2e(테스트 DB에서 0행이 나오는 케이스 → 그 id 출력·exit 1 / 모두 결과 있음 → exit 0) 통과, `./check.sh` 통과

## PR 3: feat/eval-report — 리포트 집계
- [ ] T27 R18 지표 집계 `src/eval/summary.ts` (`summarize`, `toMarkdown`) — 끝 조건: 고정 턴 기록으로 R18의 지표마다 값을 확인하는 단위 테스트(상태별 턴 수, `review`·`error`·`skipped`가 정답률 분모에서 빠짐, 첫 턴 오류 1번 + 나머지 4번 정답인 후속 턴 → "4/4(예정 5)"·불완전, 안정·흔들림·전부 오답 개수, 자기 수정률, 숫자 없는 턴이 빠진 답변 숫자 일치율, 캐시 적중률, p50·p95) 통과, md에 지표 표·오답 목록·`review` 목록·숫자 불일치 목록이 있는 단위 테스트 통과, `./check.sh` 통과
- [ ] T28 R18 평가 끝에 요약 md 쓰기와 `eval:report <json> [--cases]` 다시 채점 — 끝 조건: R18 검증 칸의 e2e(R16 실행 뒤 같은 이름 md가 생기고 정답률 줄이 있음 / 저장된 정답 결과를 바꾼 JSON → 상태가 바뀌고 LLM 호출 0번 / `--cases`로 `goldSql`을 고침 → 그 케이스 정답 결과·상태가 바뀜 / `ordered`만 고침 → 다시 조회 없이 상태가 바뀜 / 질문 문장이나 `today`를 바꿈 → 그 id 출력·JSON 그대로·exit 1 / 지문이 다른 DB에서 `--cases` → JSON 그대로·exit 1) 통과, `./check.sh` 통과

## PR 4: feat/eval-cases — 정답 세트
- [ ] T29 R12 정답 세트 초안 `apps/api/eval/cases.json` 40개 — 시나리오 1~5 녹화 질문을 포함하고, 정답 SQL은 `prompt.ts`의 별칭·기본값 규칙(국평 84 이상 85 미만, 「작년」 = 전년도 1~12월, 상승률 기본값)과 오늘 `2026-12-15`를 따른다. 해석이 갈리는 질문은 넣지 않거나 질문에 조건을 적는다(정답이 하나여야 채점할 수 있다). 정답 SQL은 평균·비율을 반올림하지 않는다(정수 정답은 정확히 비교하므로). 끝 조건: `parseCases` 단위 테스트가 `eval/cases.json`에도 돌고 유형별 개수(6·6·6·6·6·5·5)를 확인, 개발 DB에서 `pnpm --filter api eval --check-gold` exit 0, `./check.sh` 통과
  - 메모: 개발 DB는 테스트 DB와 다르다(실제 적재 데이터). `--check-gold`는 `.env`의 `DATABASE_READONLY_URL`로 돈다.
- [ ] T30 R12 사용자 검토·승인 — 케이스마다 질문·정답 SQL·결과 첫 행을 표로 보여 주고 사용자가 고칠 것을 받아 반영한다. 끝 조건: 사용자가 승인함, 고친 내용을 이 줄 아래 메모로 남김, `--check-gold` exit 0, `./check.sh` 통과
  - 메모: /next는 여기서 멈추고 사용자 답을 기다린다. 승인 전에는 PR 5를 시작하지 않는다.

## PR 5: docs/eval-baseline — 기준점·비교·분석
- [ ] T31 R19 기준점 실행 `claude-haiku-5-5`·`medium` 40개 × 5번 — 실제 호출. 시작 전에 예상 비용(약 0.5~1달러)을 알리고 승인을 받는다. 끝 조건: 리포트 JSON·md 커밋, `stoppedEarly: false`·`dataChanged: false`, `error`·`skipped` 턴 5% 이하, `./check.sh` 통과
- [ ] T32 R19 비교 실행 `claude-haiku-5-5`·`low`, `claude-sonnet-5-5`·`medium` 각 40개 × 5번 — 실제 호출. 시작 전에 T31의 실제 비용으로 예상 비용을 다시 계산해 승인을 받는다. 끝 조건: 리포트 2개 커밋, 둘 다 `stoppedEarly: false`·`dataChanged: false`·`error`·`skipped` 5% 이하, 데이터 지문(내용 해시 포함)이 T31과 같음, `./check.sh` 통과
- [ ] T33 R20 틀린 유형 분석 `docs/eval-analysis.md` — 끝 조건: 세 설정 비교표, 세 설정의 `review` 턴 판정과 그 판정을 넣은 정답률, 기준점의 오답·흔들림·`review` 틀림 턴 전부를 원인별로 분류한 표, ①에서 넘긴 관찰 3가지에 대한 판단, 다음 단계 권장안 하나와 근거 숫자가 있음. 채점 오판이 나오면 정답 세트·R14 규칙을 고치고(테스트 먼저) 세 리포트 모두 `eval:report`로 같은 기준으로 다시 채점해 커밋한 결과로 표를 씀, `./check.sh` 통과
  - 메모: `review` 판정은 사람이 한다. /next는 `review` 목록을 같은 답변끼리 묶어 표로 보여 주고 사용자 판정을 받은 뒤 문서를 쓴다. 답할 수 없음 턴은 안내 응답이 아니면 모두 `review`라 최대 75턴이다.
- [ ] T34 README 평가 실행 방법 — 끝 조건: `apps/api/README.md`에 `eval`·`--check-gold`·`eval:report`, 주요 옵션, 비용 한도와 실제 호출 비용 주의, 리포트 위치가 있음(문서 작업)

## 나중에 (②-2 후보, 지금 묶음에 넣지 않음)
- 답변 문체 다듬기 — T31 기준점 뒤에 `prompt.ts` 답변 규칙만 고친다(답변에 SQL 다시 쓰지 않기, 계산 기준을 괄호 한 줄로, 「말씀드린」 같은 상투어 빼기). 답변을 한 번 더 LLM으로 가공하는 단계는 숫자가 바뀔 위험·비용 때문에 쓰지 않는다. 고친 뒤 같은 정답 세트로 정답률·답변 숫자 일치율이 떨어지지 않는지 보고, 재생 e2e 녹화를 다시 뜬다.
