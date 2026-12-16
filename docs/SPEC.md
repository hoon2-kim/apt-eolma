# 아파트 실거래가 질의 챗봇 (apt-eolma) 스펙 — ② 정확도·일관성·비용 평가

작성일: 2026-12-16 · 원문: 「② 평가: 정답 질문 20~30개 혹은 실무수준으로 엄밀히 평가한다면 그 이상도 가능, 정확도·일관성·비용을 재고, 결과를 보고 필요하면 RAG를 넣는다.」(/spec 입력)
① 데이터 적재 + text-to-SQL API의 요구사항(R1~R11)·설계·데이터 구조는 `docs/archive/SPEC-1-text-to-sql.md`가 기준이다. 이 문서는 그 위에 평가를 더한다.

## 목표
- 실제 적재 데이터로 정답 질문 40개를 질문마다 5번씩 실제 Claude에 물어, 정답률(실행 결과 비교)·일관성(반복 흔들림)·도구 호출·답변 숫자 일치(보조 지표)·비용·지연을 숫자로 잰다.
- 현재 설정(Haiku 5.5·effort medium)의 기준점을 남기고 Haiku low·Sonnet 5.5 medium과 비교한다. 틀린 유형을 분석해 다음 단계(프롬프트 수정·고정 예시·RAG·모델 변경)를 숫자로 정한다.

### 로드맵
| 단계 | 내용 | 상태 |
|---|---|---|
| ① | 데이터 적재 + text-to-SQL 대화 API (`docs/archive/SPEC-1-text-to-sql.md`) | 완료 |
| ② | 평가 도구 + 기준점 + 모델·effort 비교 + 틀린 유형 분석 (이 문서) | 진행 |
| ②-2 | 분석 결과에 따라 필요한 만큼 개선(RAG: 질문-SQL 예시·용어, Voyage 임베딩 + pgvector). 이 평가로 켜고 끈 정확도를 비교. 별도 `/spec` | 다음 |
| ③ | Next.js 채팅 화면 + Recharts 차트 + SSE(단계 이벤트), `packages/shared` 타입 공유 | 그다음 |

### ①에서 넘어온 항목과 반영 위치
| ①에서 정한 평가 항목 | 반영 |
|---|---|
| 일관성: 같은 질문 3~5번 반복 | R16 반복 5번, R18 흔들림 지표 |
| 도구 호출: LLM 호출 수, SQL 실패 뒤 자기 수정 성공률, 안내 응답(FALLBACK) 비율 | R16 측정, R18 집계 |
| 대화 이력: 후속 질문이 앞 조건을 잇는지, 응답 `sql`이 답변과 같은 대상인지 | R12 후속 질문 유형(턴마다 정답 SQL), R14로 채점 |
| 답변 충실도: 답변 숫자가 결과 행과 맞는지 | R15 답변 숫자 일치(보조 지표. 숫자를 바꿔 쓴 답은 못 잡는 한계를 명시) |
| 비용·지연: 질문당 토큰, 캐시 적중, 응답 시간 | R17, R18 |
| 출발점: `test/fixtures/claude/` 녹화 질문 | R12 정답 세트에 시나리오 1~5 질문을 넣는다 |
| 관찰: 답변 끝에 「실행한 SQL: …」을 붙임, 덜 찬 최근 달을 "일부 기간"이라고만 적음, 시스템 프롬프트 예시 유무 | R20 분석에서 다룬다(고치는 것은 ②-2) |

## 범위 밖
- RAG·임베딩·시스템 프롬프트 고정 예시 추가·프롬프트 수정(분석 결과를 보고 ②-2에서 정한다. 결과를 보기 전에 설계하지 않는다)
- LLM 채점(LLM-as-judge). 답변 숫자 일치는 숫자 추출 규칙으로만 보고, 자동으로 정할 수 없는 답할 수 없음 턴은 사람이 판정한다
- 평가를 CI나 `check.sh`에서 실제 Claude로 돌리는 것(비용이 든다. 자동 테스트는 가짜 LLM만)
- API 응답 모양 변경(측정값은 평가 명령이 `LlmClient`를 감싸서 모은다)
- 평가 결과를 보여 주는 화면, 평가 이력 DB 테이블(리포트는 파일로 남긴다)

## 요구사항
| ID | 요구사항 | 인수 조건 (통과/실패가 갈리는 문장) | 검증 |
|---|---|---|---|
| R12 | 정답 세트 | `apps/api/eval/cases.json`은 `{ today: "2026-12-15", cases: [...] }`이다. 케이스는 40개이고 각각 `id`(겹치지 않음), `type`(아래 7유형 중 하나), `turns`(1개 이상, 각 `{ question, goldSql?, ordered? }`)를 가진다. 유형별 케이스 수는 단순 집계 6·별칭·용어 6·기간 해석 6·추이 6·순위·비교 6·후속 질문 5(턴 2개 이상)·답할 수 없음 5다. 답할 수 없음 유형의 턴에는 `goldSql`이 없고, 나머지 유형의 모든 턴에는 있다. 모든 `goldSql`은 `SqlGuard`를 통과하고, 평균·비율을 반올림하지 않는다(`round(`·`trunc(`가 있으면 오류). R14가 정수 정답은 정확히 비교하므로, 정답을 반올림해 정수로 만들면 반올림하지 않은 생성 결과가 틀린 것으로 잡히기 때문이다. `pnpm --filter api eval --check-gold`는 개발 DB의 읽기 전용 풀로 모든 `goldSql`을 실행해, 오류가 나거나 결과가 0행인 케이스 id를 출력하고 exit 1, 없으면 exit 0이다. 정답 세트는 Claude가 초안을 쓰고 사용자가 검토·승인한 뒤에 기준점을 돌린다. | 단위(형식·유형별 개수·`goldSql` 가드 통과·`round(` 든 `goldSql` → 오류), e2e(`--check-gold`: 테스트 DB에서 0행이 나오는 케이스 → 그 id 출력·exit 1 / 모두 결과 있음 → exit 0) |
| R13 | 평가 날짜 고정 | `ChatService.ask(id, question, now?)`는 `now`를 받으면 시스템 프롬프트 날짜 블록을 그 날짜(KST)로 만든다. 없으면 지금처럼 현재 시각이다. API(`ChatController`)는 `now`를 넘기지 않는다. 평가 명령은 `cases.json`의 `today`를 넘긴다. | 단위(`ChatService`: `now`를 넘기면 LLM에 간 system 날짜 블록이 `오늘은 2026-12-15(한국 시간)입니다.` / 넘기지 않으면 현재 날짜) |
| R14 | 턴 채점 | `compareResults(gold, actual, { ordered })`는 정답 SQL 결과와 생성 결과(응답 `columns`·`rows`)가 맞으면 true다. 컬럼 이름은 보지 않는다. 정답의 컬럼마다 생성 결과의 서로 다른 컬럼 하나가 대응되어, 대응된 값으로 만든 행들이 정답 행들과 같으면 맞다(생성 결과에 남는 컬럼은 허용). 행 수가 다르면 틀리다. 값 비교 방식은 정답 값의 모양으로 정한다. 정답이 정수(JS 정수, 또는 소수점 없는 숫자 문자열. 건수·합계·연도·순위)면 생성 값이 정확히 같아야 한다(1000건과 1004건, 2025와 2026은 다르다). 정답이 소수(pg의 `avg`·나눗셈 결과는 소수점 있는 문자열로 온다. 평균가·비율)면 상대 오차 0.5% 안이면 같다(둘 다 0이면 같다). 문자열은 앞뒤 공백을 지우고 비교한다. 날짜·시각 문자열(`2026-01-01`, `2026-01-01T00:00:00.000Z`, 시간대 없는 timestamp `2026-01-01 00:00:00`)은 `YYYY-MM-DD`로 맞춘 뒤 비교한다. `ordered`가 true면 행 순서까지 같아야 하고, 아니면 순서를 보지 않는다(중복 행은 개수까지 같아야 한다). `gradeTurn`은 턴 하나의 상태를 정한다. 답할 수 있는 턴: 안내 응답(`sql: null`)이면 `wrong`, 아니면 `compareResults` 결과로 `correct`·`wrong`. 답할 수 없음 턴: 고정 안내 응답(`sql: null`, `FALLBACK_ANSWER`)이면 `correct`, 그 밖은 결과나 답변 숫자와 관계없이 `review`(사람이 판정한다, R20). 빈 결과에 숫자 없는 답이라도 「반드시 오릅니다」처럼 틀린 단정일 수 있어, 거절이 적절한지는 숫자나 정규식으로 정하지 않는다. 평가 명령이 붙이는 `error`(`ask` 예외)·`skipped`(앞 턴 오류로 묻지 않음)까지 턴 상태는 다섯 가지다. | 단위(`compareResults`: 컬럼명·순서 다름 → 맞음 / 여분 컬럼 → 맞음 / 컬럼 부족 → 틀림 / 행 수 다름 → 틀림 / 정수 정답 2025↔2026·1000↔1004 → 틀림 / 소수 정답 0.4% → 맞음·0.6% → 틀림 / 소수 정답 `"152345.6700"`↔반올림한 152346 → 맞음 / 날짜·시각 문자열 → 맞음 / `ordered` 순서 다름 → 틀림, 비순서 → 맞음 / 중복 행 개수 다름 → 틀림. `gradeTurn`: 답할 수 있는 턴의 안내 응답 → `wrong` / 답할 수 없음: 안내 응답 → `correct`, 0행 + 「반드시 상승합니다」(숫자 없음) → `review`, `[{ count: 0 }]` + 「데이터가 없습니다」 → `review`, 값이 있는 행 → `review`) |
| R15 | 답변 숫자 일치(보조 지표) | `matchAnswerNumbers(answer, question, rows)`는 답변 문장의 숫자를 뽑아 `rows`의 숫자 값과 대조하고 `{ numbers, unmatched, matched }`를 돌려준다. 뽑는 형식: `15억 2,300만 원`·`8.5억`·`2,300만원`(만원 단위로 바꿈), `5.2%`, `123건`·`1,234` 같은 일반 숫자. 빼는 숫자: 질문에 있는 숫자, 연도(`2025년`, 2000~2099의 네 자리), `N월`·`N일`, `N㎡`·`N평`·`N층`·`N개월`·`N개구`. 숫자 x는 `rows`의 어떤 값 v에 대해 \|x − v\| ≤ max(v의 0.5%, 답변에 쓴 마지막 자릿수 단위의 절반)이면 맞는다(예: `15억`은 1억 단위라 v=152345만 원과 맞음, `15.2억`도 맞음). `%`는 v와 v×100 둘 다 대조한다. `matched`는 뽑은 숫자가 모두 맞으면 true, 하나라도 안 맞으면 false, 뽑은 숫자가 없으면 null(해당 없음)이다. 안내 응답은 채점하지 않는다(null). 한계: 숫자가 `rows` 어딘가에 있으면 맞으므로, 두 지역 값을 서로 바꿔 쓴 답변과 숫자 없는 답변은 잡지 못한다. 그래서 정답률(R14)의 보조 지표로만 쓰고 정규식을 더 복잡하게 만들지 않는다. | 단위(위 형식마다 뽑기·변환 / 빼는 숫자 / 반올림 경계: `15억` ↔ 152345 맞음, `16억` ↔ 152345 틀림 / `%`와 비율 0.052 / rows에 없는 숫자 → `unmatched`에 들어가고 `matched: false` / 숫자 없는 답 → `matched: null`) |
| R16 | 평가 실행과 측정 | `pnpm --filter api eval [--model claude-haiku-5-5] [--effort medium] [--repeat 5] [--cases <id 앞부분>] [--concurrency 4] [--max-cost 5] [--label <이름>]`은 고른 케이스마다 `--repeat`번, 반복마다 새 대화를 만들어 턴을 차례로 묻는다(`ChatService.ask`, `now`는 `cases.json`의 `today`). 동시에 최대 `--concurrency`개 반복을 진행한다. 반복마다 `MeteredLlmClient`와 `ChatService`를 새로 만들어, 동시에 돌아도 측정값이 다른 반복과 섞이지 않게 한다. 턴마다 LLM 호출 수, `run_sql` 실패 수(다음 요청에 들어간 `is_error: true` tool_result 수), 응답 시간(ms), 사용량(R11 합계)을 남긴다. 정답 SQL은 실행 시작 때 케이스마다 한 번 읽기 전용 풀로 실행하고, R14·R15로 채점한다. `ask`가 예외를 던지면(503 등) 그 턴은 `error`(메시지 포함)이고, 그 반복의 남은 턴은 묻지 않고 `skipped`로 기록한다(예정 턴 수를 리포트에서 셀 수 있게). 다른 반복은 계속한다. 데이터 지문(`apt_trade` 행 수·최대 `deal_date`·내용 해시)을 시작과 끝에 읽어, 다르면 리포트에 `dataChanged: true`를 쓰고 exit 1이다. 내용 해시는 id를 뺀 모든 컬럼을 정렬해 이은 문자열의 md5다(다시 적재하면 id가 바뀌므로 id는 뺀다. 금액만 정정돼도 해시가 바뀐다). 끝나면 `apps/api/eval/reports/<YYYY-MM-DD>-<model>-<effort>[-<label>].json`에 다시 채점하는 데 필요한 것을 모두 쓴다: 실행 설정, 데이터 지문, 실행 당시 케이스 스냅샷(질문·`goldSql`·`ordered`)과 정답 결과(`columns`·`rows`), 턴별 기록(상태, 응답 `answer`·`sql`·`columns`·`rows`, 답변 숫자 일치, 호출 수, 실패 수, 사용량, 비용, 응답 시간, 오류). 대화와 메시지는 개발 DB에 그대로 저장된다(API와 같은 흐름). | e2e(테스트 DB, 순서대로 응답하는 가짜 LLM, `--concurrency 1`: 케이스 2개 × 반복 2 → 턴 기록 4개, 정답 SQL과 같은 SQL을 낸 턴은 `correct`·다른 SQL은 `wrong` / SQL 오류 뒤 고친 턴은 호출 수 3·실패 수 1 / 후속 질문 케이스는 두 번째 턴 messages에 첫 턴 이력이 들어감 / 첫 턴에서 가짜 LLM이 예외 → 첫 턴 `error`·두 번째 턴 `skipped`이고 다른 반복은 기록됨 / 시스템 날짜 블록이 `today` / 리포트에 케이스 스냅샷·정답 결과·생성 `rows`가 있음. 질문을 보고 응답을 고르는 가짜 LLM, `--concurrency 4`: 호출 수·사용량이 서로 다른 케이스 4개 → 턴마다 자기 케이스의 호출 수·사용량. 평가 도중 `apt_trade` 금액 한 행을 바꿈 → `dataChanged: true`·exit 1) |
| R17 | 비용 계산과 한도 | `apps/api/src/eval/pricing.ts`에 모델별 백만 토큰당 단가(입력·출력·캐시 읽기·캐시 쓰기 5분)를 둔다(값은 작성 시점 공식 가격표, 출처 날짜를 주석에). 턴 비용 = Σ(토큰 × 단가). 단가가 없는 모델이면 LLM을 부르기 전에 오류를 출력하고 exit 1이다. 턴이 끝날 때마다 누적 비용을 더하고, 누적이 `--max-cost`(기본 5달러) 이상이 되면 새 반복을 시작하지 않는다. 이미 시작한 반복은 끝까지 묻고 기록한다. 그때 리포트에 `stoppedEarly: true`와 그때까지의 기록을 쓰고 exit 1이다. 끝까지 돌면 `stoppedEarly: false`, exit 0이다. | 단위(토큰 4종 → 비용, 단가 없는 모델 → 오류), e2e(가짜 LLM 사용량을 크게, 케이스 1개·반복 5·`--max-cost 0.01`: `--concurrency 1` → 반복 기록 1개 / `--concurrency 2` → 처음 함께 시작한 반복 2개만 기록되고 세 번째는 시작하지 않음 / 둘 다 `stoppedEarly: true`·exit 1. 단가 없는 모델 → LLM 호출 0번·exit 1) |
| R18 | 리포트 집계와 다시 채점 | 평가가 끝나면 같은 이름의 `.md` 요약을 함께 쓴다. `summarize(record)`가 만드는 지표: 상태별 턴 수(`correct`·`wrong`·`review`·`error`·`skipped`). 정답률 = `correct` / (`correct` + `wrong`) 전체·유형별(`review`·`error`·`skipped`는 분모에 넣지 않고 수를 따로 적는다. 실행되지 않은 턴을 모델의 오답으로 섞지 않으려고). 반복 회차별 정답률의 평균·표준편차. 채점 단위(케이스의 턴)마다 "k/m 정답(예정 n)"(m = 그 단위의 `correct` + `wrong`, n = 반복 수). m = n일 때만 안정(k = n)·흔들림(0 < k < n)·전부 오답(k = 0)으로 나누고, m < n이면 불완전으로 따로 센다(사유별 수와 함께). 질문당 LLM 호출 수 평균·최대. 자기 수정률(`run_sql` 실패가 1번 이상인 턴 중 성공한 조회로 끝난 턴의 비율). 안내 응답 비율. 답변 숫자 일치율(`matched`가 null이 아닌 턴 중 true 비율, 해당 없음 수를 함께). 질문당 평균 토큰 4종. 캐시 적중률(캐시 읽기 / (입력 + 캐시 읽기 + 캐시 쓰기)). 질문당 평균 비용·총비용. 응답 시간 p50·p95. 요약 md에는 이 표와 함께 오답·흔들림 턴 목록(질문, 생성 SQL, 정답 SQL), `review` 턴 목록(질문, 답변, 결과), 숫자 불일치 목록(`unmatched`)을 넣는다. `pnpm --filter api eval:report <json> [--cases <cases.json>]`은 리포트에 저장된 생성 결과를 지금의 채점 규칙(R14·R15)으로 다시 채점해 JSON의 상태·지표와 md를 다시 쓴다. LLM은 부르지 않는다. `--cases`를 주면 리포트에 있는 케이스 id마다 새 정의와 스냅샷을 비교해 이렇게 처리한다. `goldSql`이 바뀐 턴은 읽기 전용 풀로 다시 실행해 정답 결과를 바꾼다(지금 DB의 데이터 지문이 리포트와 같아야 한다). `ordered`·`type`만 바뀐 턴·케이스는 다시 조회하지 않고 스냅샷의 채점 설정만 바꾼다. 질문 문장·턴 수·턴 순서, 또는 `today`가 바뀌었으면 저장된 응답이 그 질문에 대한 것이 아니므로 다시 쓸 수 없다. 이 경우 해당 케이스 id를 출력한다. 리포트에 없는 새 케이스는 무시하고, 리포트에만 있는 케이스는 그대로 둔다. 지문이 다르거나 다시 쓸 수 없는 케이스가 하나라도 있으면 아무것도 바꾸지 않고 exit 1이다(새로 평가를 돌려야 한다). | 단위(`summarize`: 고정 기록으로 각 지표 값 / `review`·`error`·`skipped`가 정답률 분모에서 빠짐 / 첫 턴 오류 1번 + 나머지 4번 정답인 후속 턴 → "4/4(예정 5)"·불완전 / 반복 0번 성공 케이스 / 숫자 없는 턴은 일치율 분모에서 빠짐), e2e(R16 실행 뒤 같은 이름 md가 생기고 정답률 줄이 있음 / 저장된 정답 결과를 바꾼 JSON을 `eval:report` → 상태가 바뀌고 LLM 호출 0번 / `--cases`로 `goldSql`을 고침 → 그 케이스 정답 결과·상태가 바뀜 / `ordered`만 false → true로 고침 → 다시 조회 없이 순서가 다른 응답이 `wrong`으로 바뀜 / 질문 문장이나 `today`를 바꿈 → 그 id 출력·JSON 그대로·exit 1 / 지문이 다른 DB에서 `--cases` → JSON 그대로·exit 1) |
| R19 | 기준점과 비교 실행 | 사용자가 승인한 정답 세트로 실제 Claude에 세 설정을 각각 40개 × 5번 돌려 리포트를 커밋한다: ① `claude-haiku-5-5`·`medium`(기준점) ② `claude-haiku-5-5`·`low` ③ `claude-sonnet-5-5`·`medium`. 세 리포트 모두 `stoppedEarly: false`·`dataChanged: false`이고 데이터 지문(내용 해시 포함)이 같다. 세 설정을 돌리고 분석을 마칠 때까지(R19~R20) 개발 DB에 적재하지 않는다. `error`·`skipped` 턴이 전체의 5%를 넘으면 그 설정은 다시 돌린다. | 수동(리포트 3개의 설정·지문·`stoppedEarly`·`dataChanged` 확인) |
| R20 | 틀린 유형 분석 | `docs/eval-analysis.md`에 다음을 쓴다. 세 설정 비교표(정답률·표준편차·답변 숫자 일치율·질문당 비용·p50 지연). 세 설정의 `review` 턴을 사람이 판정한 결과(턴마다 맞음·틀림과 이유)와, 그 판정을 넣은 정답률을 함께 적는다. 기준점의 오답·흔들림·`review`에서 틀림으로 판정한 턴을 모두 원인별로 분류한 표(기간 해석·별칭·면적 조건·집계 방식·후속 질문 조건 이어받기·답할 수 없음 처리·채점 오판(정답 세트나 비교 규칙 문제)·안내 응답). 채점 오판이 있으면 정답 세트나 R14 규칙을 고치고(테스트 먼저), 기준점뿐 아니라 세 리포트 모두 `eval:report`로 같은 기준으로 다시 채점한 뒤 표를 쓴다(Claude를 다시 부르지 않는다). ①에서 넘긴 관찰 3가지(「실행한 SQL」 덧붙임 빈도, 덜 찬 최근 달 설명, 예시 유무의 필요성)에 대한 판단. 마지막으로 다음 단계 권장안 하나와 그 근거 숫자(예: 「별칭·용어 유형 오답 n건이 전체 오답의 x% → 용어 RAG」, 「정답률 차이 2%p 안이고 비용 3배 → 모델 유지」). | 문서(review가 표의 숫자를 리포트 JSON과 대조, 세 리포트가 같은 채점 규칙으로 다시 채점됐는지 확인) |

## 설계
기본 3계층을 그대로 쓴다. 평가 명령은 `ingest.command.ts`처럼 Nest 앱을 띄우지 않고 `ChatService`를 직접 조립한다(tsx는 데코레이터 메타데이터를 만들지 않는다. `record-claude.ts`와 같은 이유).

| 계층 | 책임 | 이 프로젝트의 위치 | 테스트 방법 |
|---|---|---|---|
| 입출력 | 인자 해석, 케이스 고르기, 동시 실행 풀, 리포트 파일 읽기·쓰기, exit code | `apps/api/src/eval/eval.command.ts` (`runEval(args, deps)`: `runIngest`처럼 의존성을 받아 exit code를 돌려줌), `eval-report.command.ts` | e2e(가짜 LLM, 테스트 DB) |
| 규칙 | 결과 비교·턴 상태, 숫자 추출·대조, 비용 계산, 지표 집계, 정답 세트 형식 검사 | `src/eval/compare.ts` (`compareResults`, `gradeTurn`), `answer-numbers.ts` (`matchAnswerNumbers`), `pricing.ts` (`costOf`), `summary.ts` (`summarize`, `toMarkdown`), `cases.ts` (`parseCases`) | 단위 |
| 저장 | 정답 SQL 실행(읽기 전용 풀), 데이터 지문(앱 DB), 대화 저장, LLM 호출 | 기존 `TradeQueryRepository`, `ConversationRepository`, `ClaudeLlmClient`를 그대로 쓴다. 측정은 `LlmClient`를 감싼 `MeteredLlmClient`(평가 명령 안)가 호출마다 보낸 messages·응답·시간을 남긴다 | e2e에 포함 |

- 바뀌는 기존 코드는 `ChatService.ask`의 `now` 인자 하나다(R13). API 응답·DB 스키마는 그대로다.
- SQL 실패 수는 `MeteredLlmClient`가 다음 요청 messages 끝의 `tool_result` 중 `is_error: true`를 세어 얻는다. 가드 거부·DB 오류·100KB 초과가 모두 이 경로라 `ChatService`를 고치지 않아도 된다.
- 정답 SQL도 `TradeQueryRepository.run()`으로 돌린다. 생성 SQL과 같은 1000행 상한·타입 변환(int8 → number, date → 문자열)을 거쳐야 비교가 공정하다.
- 측정값이 섞이지 않는 것은 구조로 보장한다. 반복마다 `MeteredLlmClient`와 `ChatService`를 새로 만들고, 기록은 그 반복의 객체에만 쌓는다(공유 카운터가 없다).
- 가짜 LLM(`ScriptedLlmClient`)은 정해 둔 순서로 응답하므로 그것을 쓰는 e2e는 `--concurrency 1`로 돈다. 동시 실행 e2e는 마지막 user 메시지(질문)를 보고 응답을 고르는 작은 가짜를 `eval.e2e-spec.ts` 안에 둔다.
- 데이터 지문은 앱 DB 연결(`DATABASE_URL`)로 읽는다. 내용 해시는 14만 행 전체를 읽어 읽기 전용 풀의 `statement_timeout` 5초에 걸릴 수 있고, 평가 명령이 직접 쓰는 SQL이라 `SqlGuard`를 거칠 이유가 없다.
- 다시 채점(`eval:report`)은 리포트 JSON만 입력으로 쓴다. 지금의 `cases.json`을 다시 읽지 않으므로, 케이스를 고쳐도 지난 리포트 내용이 몰래 바뀌지 않는다. 바꾸려면 `--cases`로 명시한다.

### 폴더 구조 (더해지는 것)
```
apps/api/
├─ .prettierignore               # eval/reports/ 추가(수백 KB JSON을 포맷 검사에서 뺀다)
├─ eval/
│  ├─ cases.json                 # 정답 세트(R12)
│  └─ reports/                   # <날짜>-<모델>-<effort>[-<label>].json · .md (커밋함)
├─ src/eval/                     # eval.command.ts · eval-report.command.ts · compare.ts · answer-numbers.ts · pricing.ts · summary.ts · cases.ts (+ *.spec.ts)
└─ test/eval.e2e-spec.ts · test/fixtures/eval/cases.json(e2e용 작은 정답 세트, 테스트 DB 샘플 데이터 기준)
docs/eval-analysis.md            # R20
docs/archive/                    # ①의 SPEC·TASKS
```

### 데이터 구조
- 정답 세트: `{ today, cases: [{ id, type, turns: [{ question, goldSql?, ordered? }] }] }`. 유형 7개: `simple`(단순 집계), `alias`(별칭·용어: 마용성·강남3구·노도강·국평), `period`(기간 해석: 작년·올해·최근 N개월·상반기), `trend`(월별 추이·차트), `rank`(순위·비교·상승률), `follow-up`(후속 질문), `unanswerable`(서울 밖·전월세·데이터 밖 기간·인사말·예측).
- 리포트 JSON: `{ config: { model, effort, repeat, concurrency, maxCost, label, today, startedAt }, dataFingerprint: { tradeRows, maxDealDate, contentHash }, dataChanged, stoppedEarly, totalCost, rescoredAt, cases: [{ id, type, turns: [{ question, goldSql, ordered, gold: { columns, rows } }] }], turns: [{ caseId, type, repeat, turnIndex, question, status, answer, sql, columns, rows, answerNumbers: { numbers, unmatched, matched }, llmCalls, sqlFailures, usage, cost, latencyMs, error }] }`. `status`는 `correct`·`wrong`·`review`·`error`·`skipped`. `skipped` 턴도 기록해 예정 턴 수를 리포트만으로 셀 수 있다.

### 실행 흐름 (`pnpm --filter api eval`)
1. 인자를 읽고 `cases.json`을 `parseCases`로 검사한다. 모델 단가가 없으면 여기서 exit 1(R17).
2. 데이터 지문을 읽고, 고른 케이스의 정답 SQL을 한 번씩 실행해 케이스 스냅샷과 함께 리포트에 담는다.
3. (케이스 × 반복) 작업을 `--concurrency`개씩 돌린다. 반복마다 `MeteredLlmClient`·`ChatService`를 새로 만들고 `createConversation` → 턴마다 `ask(id, question, today)` → 채점(`gradeTurn`·`matchAnswerNumbers`)·비용(R17). 턴이 오류면 남은 턴은 `skipped`. 누적 비용이 한도를 넘으면 새 작업을 꺼내지 않는다.
4. 데이터 지문을 다시 읽어 시작과 비교하고, 리포트 JSON과 요약 md(R18)를 쓰고 exit code를 돌려준다.

## 기술 결정
| 항목 | 결정 | 이유 |
|---|---|---|
| 평가 데이터 | 개발 DB의 실제 적재 데이터(2024-12~2026-12, 약 14만 건), 오늘 날짜는 `2026-12-15`로 고정 | 실제 질문 분포로 재야 의미가 있다. 날짜를 고정해야 「작년」·「최근 12개월」의 정답이 날마다 바뀌지 않는다. 지문(행 수·최대 계약일·id를 뺀 내용의 md5)을 시작·끝에 읽어 평가 중 적재와 리포트 사이의 데이터 차이를 잡는다. 행 수·최대 날짜만으로는 금액 정정을 못 잡는다 |
| 정답 판정 | 정답 SQL 결과와 생성 결과의 값 비교(R14). 정수 정답은 정확히, 소수 정답만 0.5% 오차 | ①에서 정한 실행 결과 비교. SQL 문자열 비교는 같은 뜻의 다른 SQL을 틀리게 본다. 모든 숫자에 오차를 주면 연도·건수가 조금 달라도 통과한다. 컬럼별 정책을 케이스에 적는 대신 값의 모양으로 정해 정답 세트를 단순하게 둔다 |
| 답할 수 없음 채점 | 고정 안내 응답만 자동 정답, 나머지는 모두 `review`로 사람이 판정 | 행 수만 보면 `[{ count: 0 }]` + 「없습니다」를 오답으로 본다. 숫자만 보면 숫자 없는 틀린 단정(「반드시 오릅니다」)을 정답으로 본다. 거절 표현 정규식이나 LLM 채점은 넣지 않는다. 대신 사람이 볼 양이 최대 5케이스 × 5번 × 3설정 = 75턴이다. 같은 답변은 묶어서 판정한다 |
| 답변 숫자 일치 | 정규식 숫자 추출 + 반올림 허용 대조(R15), 보조 지표 | 비용 0원, 결과가 매번 같다. 계산한 숫자(두 행의 차이)는 `unmatched`로 나와 사람이 보고, 숫자를 바꿔 쓴 답은 잡지 못한다. 한계로 알고 쓰며 정규식을 더 키우지 않는다 |
| 측정 | 평가 명령이 반복마다 `LlmClient`를 감싸서 센다 | `record-claude.ts`와 같은 방식. API 응답과 `ChatService` 테스트를 바꾸지 않는다. 반복마다 새로 만들어 동시 실행에서도 섞이지 않는다 |
| 동시 실행 | 기본 4개 | 한 판(200번)이 약 5분. 지연은 동시 호출 영향이 있어 참고값으로 본다 |
| 비용 한도 | 기본 5달러, 넘으면 새 반복을 시작하지 않음 | Sonnet이나 반복 수 설정 실수로 비용이 불어나는 것을 막는다. 예상: Haiku 한 판 약 0.5~1달러, Sonnet 약 3배 |
| 리포트 | JSON(케이스 스냅샷·정답 결과·생성 결과 포함)·md(요약) 모두 커밋, `eval/reports/`는 prettier 검사에서 뺌 | ②-2에서 개선 전후를 같은 기록으로 비교한다. 채점 규칙이나 정답을 고치면 Claude를 다시 부르지 않고 `eval:report`로 다시 채점한다 |
| 테스트 | 채점·집계는 단위, 평가 명령은 가짜 LLM + 테스트 DB e2e | 실제 Claude 호출은 R19에서 수동으로만(비용) |

## 결정 기록 (인터뷰)
| 질문 | 답 |
|---|---|
| 평가 규모 | 정답 질문 40개 × 반복 5번(유형 7개, 유형별 5~6개) |
| 평가 데이터·날짜 | 실제 적재 데이터 + 오늘 날짜 고정(2026-12-15). `ChatService.ask`에 날짜 주입 |
| 답변 충실도 채점 | 숫자 추출 규칙(LLM 채점 안 함) |
| ②의 범위 | 평가 도구 + 기준점 + Haiku·Sonnet·effort 비교 + 틀린 유형 분석. RAG는 결과를 보고 ②-2에서 별도 `/spec` |
| 결과 비교 규칙 | 값 기준 느슨한 비교(컬럼명 무시, 여분 컬럼 허용, 상대 오차 0.5%, 순서는 `ordered`만) |
| ① 문서 | `docs/archive/`로 옮기고 새 SPEC·TASKS. 요구사항·작업 번호는 ①에 이어 R12·T20부터 |
| 정답 세트 작성 | Claude 초안 → 사용자 검토·승인 후 기준점 실행 |
| 비용 한도 | 기본 5달러, 넘으면 멈춤(`--max-cost`) |
| 측정 방법 | 평가 명령에서 `LlmClient`를 감싸서 셈(`ChatService`·API 응답은 그대로) |
| 동시 실행 | 기본 4개(`--concurrency`) |
| 리포트 커밋 | JSON·요약 md 모두 커밋 |
| 오류 턴 처리(기본값) | 정답률 분모에서 빼고 따로 센다. 오류가 5%를 넘으면 그 설정을 다시 돌린다 |
| 오류로 건너뛴 후속 턴 | `skipped`로 기록. 단위마다 "k/m 정답(예정 n)", m < n이면 불완전으로 따로 셈(리뷰 반영) |
| 스펙 2차 리뷰(2026-12-16) 반영 | ① 답할 수 없음은 고정 안내 응답만 자동 정답, 나머지 `review` ② `eval:report --cases`: `goldSql` 변경은 다시 조회, `ordered`·`type` 변경은 설정만 갱신, 질문·턴 구성·`today` 변경은 다시 쓸 수 없어 exit 1 |
| 스펙 리뷰(2026-12-16) 반영 | ① 정수 정답은 정확 비교, 소수만 0.5% 오차 ② 답할 수 없음은 안내 응답·빈 결과 + 숫자 없는 답만 자동 정답, 나머지 `review` ③ 데이터 지문에 내용 해시, 시작·끝 비교, 평가 기간 적재 금지 ④ 리포트에 케이스 스냅샷·정답 결과·생성 결과를 저장하고 `eval:report`로 다시 채점(세 설정 모두 같은 기준) ⑤ 턴 상태 5가지와 예정·채점 수 분리 ⑥ 충실도 → 답변 숫자 일치(보조 지표), 숫자 없으면 해당 없음 ⑦ 동시 실행 측정·비용 한도 e2e |

## 완료 기준
- `./check.sh` 종료 코드 0 (타입 검사, lint, 단위 테스트, e2e)
- review가 요구사항마다 구현·테스트를 대조해 빠진 것 없음
- 사용자가 승인한 `apps/api/eval/cases.json`, 세 설정의 리포트(JSON·md)가 `apps/api/eval/reports/`에 커밋됨
- `docs/eval-analysis.md`에 비교표·오답 원인 분류·다음 단계 권장안이 있음
- `apps/api/README.md`에 평가 실행 방법(`eval`, `--check-gold`, `eval:report`, 주요 옵션, 비용 주의)이 있음
