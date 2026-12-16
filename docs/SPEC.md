# 아파트 실거래가 질의 챗봇 (apt-eolma) 스펙 — ① 데이터 적재 + text-to-SQL API

작성일: 2026-12-13 · 원문: 사용자 기획 요약 「아파트 실거래가 질의 챗봇」(/spec 입력)

## 목표
- 서울 아파트 매매 실거래가(2023-01~)를 자연어로 물으면, LLM이 SQL을 만들어 실행하고 그 결과로 답하는 대화형 API를 제공한다.
- 학습 목표: function calling(`run_sql` 도구), 대화 컨텍스트 관리, 구조화 출력, (② RAG), (② 정확도 평가).

### 로드맵 (SPEC 하나 = PR 하나)
| 단계 | 내용 | 상태 |
|---|---|---|
| ① | 데이터 적재 + text-to-SQL 대화 API (이 문서) | 진행 |
| ② | 평가를 먼저 만든다(정답 질문 20~30개, 실행 결과 비교, 비용 리포트). 틀린 유형을 분석한 뒤 필요한 만큼만 RAG(질문-SQL 예시·용어, Voyage 임베딩 + pgvector)를 넣고, RAG 켜고 끈 정확도와 Haiku 5.5·Sonnet 5.5를 비교 | 다음 |
| ③ | Next.js 채팅 화면 + Recharts 차트 + SSE(단계 이벤트). API 요청·응답 타입은 `packages/shared`로 옮겨 api·web이 같이 쓴다 | 그다음 |

### ②로 넘기는 평가 항목 (①을 하며 정함)
①의 자동 테스트는 "Claude가 이렇게 답하면 코드가 맞게 처리하는가"만 본다(재생 e2e는 녹화를 그대로 튼다). Claude가 매번 잘 답하는지는 ②의 평가에서 실제 적재 데이터로 잰다. ②의 `/spec`에서 아래를 인수 조건으로 옮긴다.
- 일관성: 같은 질문을 3~5번 반복해 정답률의 흔들림을 본다(①에서 따옴표 붙은 SQL 오류가 한 번 나왔고, 프롬프트 수정은 녹화 한 번으로만 확인했다).
- 도구 호출: 질문당 LLM 호출 수, SQL 실패 뒤 자기 수정 성공률, 안내 응답(FALLBACK) 비율.
- 대화 이력: 후속 질문 케이스(앞 조건을 이어받는지, 응답 `sql`이 답변과 같은 대상인지).
- 답변 충실도: 답변 문장의 숫자가 결과 행과 일치하는지(실행 결과 비교만으로는 못 잡는다).
- 비용·지연: 질문당 토큰, 캐시 적중(`cache_read_input_tokens`), 응답 시간.
- 출발점: `apps/api/test/fixtures/claude/`의 실제 녹화(시나리오 1~4, SQL 오류)를 첫 평가 케이스로 쓴다. ①에서 새로 실제 확인한 질문도 여기에 모은다.

## 범위 밖
- 로그인·사용자 계정(대화 ID만으로 접근)
- 화면(③), SSE·토큰 단위 스트리밍(③에서 단계 이벤트만)
- RAG·임베딩·평가 스크립트(②). ①에서 지역 별칭은 시스템 프롬프트에 고정 사전으로 둔다.
- 서울 밖 지역, 2023년 이전 데이터, 전월세·분양권
- 실제 Claude API를 부르는 자동 테스트(테스트는 가짜 LLM으로만 돌린다. 비용 0원)
- 배포

## 요구사항
| ID | 요구사항 | 인수 조건 (통과/실패가 갈리는 문장) | 검증 |
|---|---|---|---|
| R1 | 실거래가 적재 | `pnpm --filter api ingest --from 2023-01 --to 2023-02`를 실행하면 서울 25개구 × 각 월을 구·월 단위로 `MolitClient`에서 조회한다. 한 구·월은 `totalCount`를 보고 모든 페이지를 받는다(`numOfRows`는 주입 가능한 페이지 크기, 기본 1000). 다 받은 뒤 그 구·월의 기존 행을 지우고 새 행을 넣는 일을 한 트랜잭션으로 처리한다(교체). 그래서 (a) 같은 명령을 두 번 실행해도 `apt_trade` 행 수가 같고, (b) 단지·면적·층·계약일·금액이 모두 같은 서로 다른 거래도 건수대로 남으며, (c) 이미 넣은 거래가 다음 적재 때 해제(`cdealType`이 `O`)로 오면 빠진다. 해제된 거래는 넣지 않는다. 금액 문자열 `"82,500"`은 정수 `82500`(만원)으로 저장한다(앞뒤 공백이 있어도 같다). 페이지 하나라도 실패하면 그 구·월의 기존 행은 그대로 둔다. 나머지 구·월은 계속 진행한 뒤 실패한 구·월 목록을 출력하고 exit code 1로 끝난다. | 단위(응답→행 변환), e2e(가짜 `MolitClient`, 페이지 크기 10 주입: 3페이지 25건 전부 적재 / 2회 실행 시 행 수 동일 / 같은 값 거래 2건 보존 / 해제 응답으로 재적재하면 그 행 제외 / 2페이지 실패 시 그 구·월 행 그대로 + exit 1) |
| R2 | 대화 생성 | `POST /conversations` → 201 + `{ id: <uuid> }`. `conversation` 행이 1개 늘어난다. | e2e |
| R3 | 단순 집계 질문 (시나리오 「작년 마포구 84㎡ 평균 거래가는?」) | `POST /conversations/:id/messages { question }` → 201 + `{ answer, sql, columns, rows, chart, usage }`. LLM이 `run_sql`로 마지막으로 성공한 SQL과 그 결과 행이 응답의 `sql`·`rows`에 들어간다. `message` 테이블에 user 1행, assistant 1행(answer·sql·토큰 사용량 포함)이 저장된다. 결과 행(`rows`)은 저장하지 않는다. | e2e(가짜 LLM이 정해진 SQL로 `run_sql` 호출) |
| R4 | 후속 질문 컨텍스트 (시나리오 「그럼 성동구는?」) | `LlmClient`에 넘기는 messages는 같은 대화에서 이미 끝난 턴 최대 10개(질문·답변·실행 SQL, 오래된 순)와 현재 질문으로 이뤄진다. 2번째 질문에는 1턴이 들어간다. 11번째 질문에는 1~10턴이 모두 들어가고, 12번째 질문에는 2~11턴이 들어간다(1턴 빠짐). 다른 대화의 메시지는 들어가지 않는다. | 단위(`ChatService`, 가짜 저장소·LLM) |
| R5 | 지역 별칭·모호한 질문 기본값 (시나리오 「마용성 중에 제일 많이 오른 곳은?」) | 시스템 프롬프트에 별칭 사전(마용성=마포·용산·성동, 강남3구=강남·서초·송파, 노도강=노원·도봉·강북, 국평=전용 84㎡ 전후(84~85㎡ 미만)), 「작년」=오늘 기준 전년도 1~12월 규칙, 상승률 기본값(최근 12개월과 그 직전 12개월의 ㎡당 평균 거래가 비교) 규칙, 「답변에 계산 기준을 적는다」 규칙, 「상승률은 "집값이 가장 오른 곳"이라고 단정하지 않고 "이 기간 거래 사례 기준 ㎡당 평균가 변화"라고 표현한다(거래된 단지 구성이 기간마다 달라지기 때문)」 규칙이 들어간다. 오늘 날짜는 프롬프트 끝(캐시 구간 밖)에 넣는다. | 단위(`buildSystemPrompt`) |
| R6 | 차트용 데이터 (시나리오 「강남구 월별 거래량 추이 보여줘」) | LLM 최종 출력은 구조화 출력 스키마 `{ answer: string, chart: { type: "line"\|"bar", x: string, y: string } \| null }`를 따른다. `chart.x`와 `chart.y`가 마지막으로 성공한 `run_sql` 결과의 컬럼명이면 응답 `chart`에 그대로 담는다. 컬럼이 없으면 `chart: null`로 바꾼다. | 단위(`ChatService`) |
| R7 | SQL 안전장치 | `SqlGuard`는 `SELECT`/`WITH`로 시작하는 단일 문만 통과시킨다. `INSERT`·`UPDATE`·`DELETE`·`DROP`·`ALTER`·`CREATE`·`GRANT`·`COPY`, 세미콜론으로 이은 다중 문, `pg_`·`information_schema` 참조, `apt_trade` 밖의 테이블은 거부한다. 결과 행 수 제한은 SQL 문자열을 고치지 않는다. `TradeQueryRepository`가 트랜잭션 안에서 `DECLARE c CURSOR FOR <sql>`로 열고 `FETCH 1000`만 읽는다. 그래서 서브쿼리·CTE 안에만 `LIMIT`이 있어도 최상위 결과는 최대 1000행이고, 원래 `ORDER BY` 순서도 유지된다. 결과를 LLM에 넘기는 `tool_result` JSON이 100KB(UTF-8 바이트)를 넘으면 결과 대신 「결과가 너무 큽니다」 오류를 `is_error`로 돌려주고, 그 조회는 성공한 조회로 치지 않는다. DB 차원에서도 `run_sql`은 읽기 전용 역할(`apt_reader`, `apt_trade` SELECT 권한만, `statement_timeout` 5초)로만 실행한다. 그 역할로 `INSERT`를 시도하면 권한 오류가 나고 행 수는 그대로다. | 단위(`SqlGuard`, `ChatService`: 결과 JSON 100KB 초과 → `is_error`·성공한 조회로 치지 않음 / 한글은 UTF-8 바이트로 잼), e2e(`TradeQueryRepository`: 1,500행이 나오는 SQL·서브쿼리에만 `LIMIT 1`이 있는 SQL·CTE 안에만 `LIMIT`이 있는 SQL → 각각 1000행 / `ORDER BY` 순서 유지 / 읽기 전용 역할) |
| R8 | SQL 실패 시 LLM 자기 수정과 한도 | 요청에 `disable_parallel_tool_use: true`를 넣어 응답 하나에 도구 호출은 최대 1개다. `run_sql`은 질문 하나에 최대 3번 실행한다. 실패(가드 거부·DB 오류)하면 오류 메시지를 `is_error: true` tool_result로 돌려주어 다시 시도하게 한다. 세 번째 실행 결과를 받은 뒤 최종 답변을 만드는 LLM 호출 1번은 허용한다(질문 하나에 LLM 호출 최대 4번). 다음 경우에는 201 + `answer: "질문에 답하지 못했습니다. 지역·기간·면적을 넣어 다시 질문해 주세요."`, `sql: null`, `rows: []`, `chart: null`을 돌려준다. ① 4번째 LLM 호출이 또 도구를 요청한다. ② 성공한 `run_sql` 없이 최종 답변을 낸다(조회 없이 만든 숫자 차단. 인사말에도 이 안내문이 나간다). ③ 최종 응답의 `stop_reason`이 `end_turn`이 아니다(`refusal`·`max_tokens`·`model_context_window_exceeded` 등. 잘린 JSON은 파싱하지 않는다). ④ 최종 출력이 JSON으로 읽히지 않거나 스키마 모양(`answer` 문자열, `chart` 객체 또는 null)과 다르다(구조화 출력이 스키마를 보장하지만 방어로 둔다). 이 경우에도 user·assistant 메시지는 저장한다. | 단위(`ChatService`: 3번 실패 후 4번째 호출이 도구 요청 / 3번째 성공 후 최종 답변 / 도구 없이 바로 답변 / refusal / `max_tokens`·`model_context_window_exceeded`로 잘린 최종 JSON / `answer`가 문자열이 아닌 최종 출력 → 예외 없이 안내 응답 + 메시지 저장) |
| R9 | 입력 검증 | `question`이 없거나 공백뿐이거나 500자를 넘으면 400이고(길이는 앞뒤 공백을 지운 뒤 글자 수, 즉 코드 포인트 수로 센다. 이모지도 1자), NUL 문자(`\u0000`)가 있어도 LLM을 부르기 전에 400이고 `message` 행 수는 그대로다. `:id`가 UUID 형식이 아니면 400, 없는 대화면 404이고 `message` 행 수는 그대로다. 오류 본문은 NestJS 기본 형식 `{ statusCode, message, error }`를 쓴다. | e2e |
| R10 | LLM API·조회 DB 장애 | `LlmClient`가 일시 장애 API 오류(연결 실패·5xx·429 재시도 소진)를 던지면 503 + `{ statusCode: 503, message: "LLM 서비스를 사용할 수 없습니다" }`. 400·401·403·404(키·모델 이름·요청 모양 문제)는 기다려도 낫지 않으므로 500이다. `run_sql` 실행 중 읽기 전용 DB에 닿지 못하면 그 오류를 LLM에 돌려주지 않고 바로 503 + `{ statusCode: 503, message: "데이터베이스를 사용할 수 없습니다" }`. 닿지 못한 경우: 연결 거부·연결 시간 초과(3초), 연결 뒤 쿼리 응답 없음(클라이언트 `query_timeout` 7초, `statement_timeout` 5초보다 길게), 연결 끊김(소켓 오류·pg의 연결 종료), SQLSTATE 08 계열과 `57P01`~`57P03`(관리자 종료·장애 종료·서버 시작 중). SQL 자체의 오류(문법·권한·`statement_timeout`(57014))와 결과 변환 오류(number 범위를 넘는 bigint 등)는 지금처럼 `is_error` tool_result로 돌려준다(R8). 두 경우 모두 이 질문의 user 메시지도 저장하지 않는다(`message` 행 수 그대로). | 단위(`ChatService`: 일시 장애 4종 → 503 / 400·401·403·404 → 그대로 던짐(500), `TradeQueryRepository` 오류 분류: 연결 장애 7종 / SQL·변환 오류 3종, 연결 장애면 rollback 없이 연결을 버림), e2e(LLM 장애: 가짜 LLM이 예외를 던짐(첫 호출 연결 실패·도구 실행 뒤 두 번째 호출 5xx·429) → 503·행 수 그대로 / 조회 DB 장애: 읽기 전용 풀이 닫힌 포트를 가리킴·연결만 받고 응답하지 않는 서버·연결·인증 뒤 SQL 실행부터 멈추는 프록시 → 각각 503·행 수 그대로·LLM 호출 1번 / bigint 범위 초과는 변환 오류이고 다음 조회 정상) |
| R11 | 토큰·비용 기록과 프롬프트 캐싱 | 한 질문에서 LLM 호출이 여러 번이면 `input_tokens`·`output_tokens`·`cache_read_input_tokens`·`cache_creation_input_tokens`를 모두 더한다. 합계를 assistant 메시지 행과 응답 `usage`에 담는다. `ClaudeLlmClient` 요청은 도구 정의와 시스템 프롬프트의 고정 부분 끝에 `cache_control: { type: "ephemeral" }`을 단다. | 단위(사용량 합산, 요청 본문 조립) |

## 설계
기본 3계층이다. 외부 API(Claude·국토부)는 저장 계층의 어댑터로 둔다. 별도 계층이 아니고, 테스트에서 가짜로 바꿔 끼우려고 인터페이스만 둔 것이다.

| 계층 | 책임 | 이 프로젝트의 위치 | 테스트 방법 |
|---|---|---|---|
| 입출력 | 요청 검증(DTO, `ParseUUIDPipe`), 상태 코드 변환(LLM 오류→503). 규칙은 두지 않음 | `apps/api/src/chat/chat.controller.ts` (`ChatController`), `chat.dto.ts` | e2e |
| 규칙 | 대화 이력 조립(이미 끝난 턴 최대 10개, R4), 시스템 프롬프트, `run_sql` 도구 루프(한도는 R8), 구조화 출력 검증·chart 보정, 사용량 합산, SQL 검증 | `apps/api/src/chat/chat.service.ts` (`ChatService`), `chat/prompt.ts` (`buildSystemPrompt`), `sql/sql-guard.ts` (`SqlGuard`), `ingest/ingest.service.ts` (`IngestService`: 응답→행 변환, 전체 페이지 수집 후 구·월 교체) | 단위(저장 계층·LLM은 가짜) |
| 저장 | DB 읽기·쓰기, 외부 API 호출만 | `conversation/conversation.repository.ts`, `sql/trade-query.repository.ts`(읽기 전용 풀), `ingest/trade.repository.ts`, `llm/llm.client.ts` (`LlmClient` 인터페이스 + `ClaudeLlmClient`), `ingest/molit.client.ts` (`MolitClient`) | e2e에 포함 |

- 읽기 쉬움의 기준: `ChatService.ask()` 하나만 읽어도 이력 조회 → LLM 호출 → SQL 실행 → 결과 전달 → 답변 저장의 흐름이 보여야 한다. 프롬프트, SQL 검사, 외부 통신처럼 긴 부분만 분리한다. 범용 에이전트 프레임워크, 상속 구조, 여러 공급자 공통 추상화는 두지 않는다.
- 개발용 샘플 데이터: `apps/api/src/db/seed.sql`(마포·용산·성동·강남 4개구 × 2024-12~2026-11, 수백 행, **가짜 값**). e2e와 실제 Claude 수동 확인에 쓴다. 실제 데이터는 T5 적재 이후 사용한다.

### 폴더 구조
```
apt-eolma/
├─ package.json · pnpm-workspace.yaml   # pnpm workspace (apps/*)
├─ docker-compose.yml                   # postgres:16 (+ pgvector 이미지, ②에서 사용)
├─ docker/init-test-db.sql              # 같은 컨테이너에 테스트 DB(apt_eolma_test) 생성
├─ check.sh · check-file.sh
├─ docs/SPEC.md · docs/TASKS.md
└─ apps/
   ├─ api/                              # NestJS (①②)
   │  ├─ .env.example                   # 복사해 .env로(gitignore됨)
   │  ├─ src/
   │  │  ├─ main.ts · app.module.ts     # app.module이 전역 예외 필터를 등록
   │  │  ├─ common/       app-exception.filter.ts(도메인 예외 → HTTP 상태 코드)
   │  │  ├─ db/           database.module.ts · schema.ts(Kysely 타입) · migrate.ts · migrations/ · seed.sql · seed.ts
   │  │  ├─ chat/         chat.controller.ts · chat.service.ts · chat.module.ts · chat.dto.ts · chat.errors.ts · prompt.ts · answer.schema.ts
   │  │  ├─ conversation/ conversation.repository.ts
   │  │  ├─ sql/          sql-guard.ts · trade-query.repository.ts
   │  │  ├─ llm/          llm.client.ts
   │  │  └─ ingest/       molit.client.ts · ingest.service.ts · trade.repository.ts · ingest.command.ts
   │  └─ test/            *.e2e-spec.ts · record-claude.ts(실제 Claude 녹화 명령)
   │     ├─ fakes/        scripted-llm.client.ts(ScriptedLlmClient: 정해 둔 응답·녹화 재생)
   │     └─ fixtures/     claude/(실제 Claude 요청·응답 녹화) · molit/(국토부 응답 녹화)
   └─ web/                              # Next.js (③에서 생성)
```

### 데이터 구조
- `apt_trade`(id, sgg_code, sgg_name, umd_name 법정동, apt_name, exclusive_area numeric ㎡, floor, deal_amount int 만원, deal_date date, build_year). 원천에 거래 식별자가 있는지 확인되지 않아 유일 키는 두지 않는다. 대신 구·월 단위로 교체한다(R1). 인덱스는 (sgg_code, deal_date)와 (sgg_name, deal_date)에 둔다.
- `conversation`(id uuid, created_at)
- `message`(id, conversation_id → conversation, role `user`\|`assistant`, content text, sql text null, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, created_at)

### 요청 흐름 (`POST /conversations/:id/messages`)
1. `ChatController`가 DTO·UUID를 검증한다. `ChatService.ask(id, question)`을 부르고, 대화가 없으면 404를 낸다.
2. `ConversationRepository`에서 이미 끝난 턴을 최대 10개 읽는다. 각 턴을 `user: 질문` / `assistant: 답변 + (실행 SQL)` 텍스트로 이어 붙인다. 이전 턴의 도구 호출 원본과 thinking 블록은 다시 보내지 않는다(토큰 절약).
3. `LlmClient.create({ system, tools: [run_sql], messages, output_format })`를 부른다. 응답이 `tool_use`이면 `SqlGuard` → `TradeQueryRepository.run(sql)` → tool_result를 붙여 다시 부른다(한도는 R8). 한 질문 안의 도구 반복에서는 `response.content`를 손대지 않고 그대로 이어 붙인다.
4. 성공한 `run_sql`이 있는지 확인하고(R8), 최종 구조화 출력을 검증하고 chart를 보정한 뒤, user·assistant 메시지를 한 트랜잭션으로 저장하고 응답한다.

## 기술 결정
| 항목 | 결정 | 이유 |
|---|---|---|
| 백엔드 | NestJS + TypeScript | 사용자 주력 스택 |
| DB | PostgreSQL 16 (docker-compose), pgvector 확장 이미지 | ②의 RAG를 같은 DB에서 처리 |
| DB 접근 | Kysely + `pg`, 마이그레이션은 Kysely `Migrator` | LLM이 만든 SQL을 raw로 다루는 방식과 맞춤(사용자 선택) |
| LLM | Claude API, 공식 SDK `@anthropic-ai/sdk`, 모델은 `LLM_MODEL` 환경변수(기본 `claude-haiku-5-5`) | 질문 1,000개에 약 $2로 가장 저렴. ②에서 `claude-sonnet-5-5`와 정확도·비용 비교 |
| 사고 깊이 | adaptive thinking(기본) + `LLM_EFFORT` 환경변수(기본 `medium`) | 비용을 줄이는 손잡이. ②에서 `low`와 비교 측정 |
| function calling | `run_sql({ sql })` 도구 하나, `strict: true`, `tool_choice: auto` + `disable_parallel_tool_use: true` | 원문 「LLM이 SQL을 만들어 실행」을 그대로 구현. 병렬 호출을 막아 횟수 계산을 단순하게 함. `auto`는 호출을 보장하지 않으므로 R8 ②로 막음 |
| 구조화 출력 | 최종 답변은 `output_config.format` JSON 스키마(`answer.schema.ts`), `strict: true` 도구와 한 요청에 함께 씀 | 차트 데이터를 기계가 읽을 수 있게. T3의 요청 조립 단위 테스트에서 두 설정이 함께 들어가는지 확인하고, 실제 호출로 시나리오를 확인 |
| 실거래가 원천 | 공공데이터포털 15126468 「국토교통부_아파트 매매 실거래가 상세 자료」, `https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev`, 요청 `serviceKey`(발급받은 인코딩된 키를 그대로)·`LAWD_CD`·`DEAL_YMD`·`pageNo`·`numOfRows`·`_type=json`, 응답 JSON. 쓰는 필드: `sggCd`(숫자)·`umdNm`·`aptNm`·`excluUseAr`(숫자 ㎡)·`floor`·`dealAmount`(문자열 `"65,400"` 만원)·`dealYear`·`dealMonth`·`dealDay`·`buildYear`·`cdealType`(해제 `"O"`, 아니면 `" "`) | 상세판도 기본판처럼 해제 필드(`cdealType`·`cdealDay`)가 있고 단지 번호(`aptSeq`)·법정동 코드·도로명이 더 있다. 둘 다 거래 식별자는 없어 구·월 교체(R1)를 유지한다. JSON이 되므로 XML 파서를 쓰지 않는다. 항목 1건이면 `item`이 객체, 0건이면 `items`가 `""`로 온다(2026-12 실제 응답으로 확인) |
| 임베딩(②) | Voyage AI API | Anthropic에 임베딩 API가 없음. 사용자 선택 |
| 프론트(③) | Next.js + Recharts | 사용자 선택 |
| 테스트 | Jest(Nest 기본) + supertest. e2e는 docker의 테스트 DB, LLM·국토부는 가짜 | 실제 API 비용 0원, 결과가 매번 같음 |
| 패키지 관리 | pnpm workspace | `apps/api`, `apps/web`을 한 레포에서 관리 |
| 비밀값 | `apps/api/.env`(gitignore됨): `ANTHROPIC_API_KEY`, `MOLIT_API_KEY`, `DATABASE_URL`, `DATABASE_READONLY_URL`, `LLM_MODEL`, `LLM_EFFORT` | `.env.example`에 키 이름만 둠 |

## 결정 기록 (인터뷰)
| 질문 | 답 |
|---|---|
| LLM 공급자 | 비용 비교 후 Claude 선택(Claude·OpenAI·Gemini 비교) |
| 기본 모델 | Claude Haiku 5.5. 구현·테스트하면서 비용 절감 방법을 계속 본다 → R11(토큰 기록·캐싱), ②(비용 리포트·모델·effort 비교)에 반영 |
| 데이터 범위 | 서울 25개구, 2023-01부터 |
| SQL 생성 방식 | LLM이 SQL을 직접 생성 + 안전장치(읽기 전용 계정, SELECT 단일 문 검증, LIMIT, 타임아웃) |
| 인증 | 로그인 없음, 서버가 발급한 대화 ID |
| 프론트엔드 | Next.js + Recharts (③) |
| RAG 대상 | 질문-SQL 예시 + 용어 설명 (②) |
| RAG 임베딩 | Voyage AI API (②) |
| 평가 채점 | 실행 결과 비교(정답 SQL 결과와 생성 SQL 결과 대조) (②) |
| 응답 방식 | ①은 JSON 한 번에. SSE는 ③에서 단계 이벤트만 |
| 모호한 질문(「제일 많이 오른」) | 기본값(최근 12개월과 그 직전 12개월의 ㎡당 평균가 상승률)을 적용하고 답변에 계산 기준을 명시 |
| SPEC 분할 | 3단계(① API, ② 평가+RAG, ③ 화면) |
| ORM | Kysely / raw pg |
| 오류 처리 | SQL 오류는 LLM에 돌려줘 고치게 함(`run_sql` 최대 3번 + 최종 답변 호출 1번), 끝내 실패하면 201 + 안내 문구, LLM API 장애는 503 |
| 스펙 리뷰(2026-12-14) 반영 | ① 유일 키 대신 구·월 단위 교체 적재(같은 값 거래 보존, 해제 반영), ② 전체 페이지 수집과 중간 실패 시 기존 행 보존, ③ 성공한 `run_sql` 없이 낸 답변은 안내문으로 대체, ④ 한도 = `run_sql` 3번 + 최종 답변 호출 1번, 병렬 호출 끔, ⑤ 이력 = 이미 끝난 턴 최대 10개 + 현재 질문, ⑥ 결과 행은 저장하지 않음 |
| 스펙 3차 리뷰(2026-12-14, 학습 순서) 반영 | 기능은 그대로 두고 작업 순서만 바꿈: 안전장치 → 실제 Claude로 질문 하나 끝까지 처리(응답 기록) → 이력·자기 수정·사용량 → 전체 적재 → README. 샘플 데이터(seed)를 둠. ②는 평가 먼저, RAG는 필요한 만큼. 상승률 답변 표현 규칙 추가 |
| API 문서·타입 공유(2026-12-15) | Swagger는 쓰지 않는다. 같은 레포의 TypeScript 프론트라 ③에서 `packages/shared` 타입 공유로 대신한다(응답이 바뀌면 web에서 타입 오류로 바로 드러남) |
| 스펙 2차 리뷰(2026-12-14) 반영 | ① 적재 페이지 크기를 주입 가능하게(테스트 10), ② 1000행 제한은 SQL 문자열 보정 대신 커서 `FETCH 1000`(서브쿼리·CTE `LIMIT` 우회 차단, 순서 유지), ③ `max_tokens` 잘림 테스트 추가 |

## 완료 기준
- `./check.sh` 종료 코드 0 (타입 검사, lint, 단위 테스트, e2e)
- review가 요구사항마다 구현·테스트를 대조해 빠진 것 없음
- `apps/api/README.md`에 실행 방법(docker compose, 마이그레이션, ingest, 서버 실행)과 실제 Claude로 시나리오 4개를 확인하는 curl 예시가 있음
