# apt-eolma API

서울 아파트 실거래가를 자연어로 묻는 대화 API. 질문을 받으면 Claude가 `run_sql` 도구로 실거래 테이블(`apt_trade`)을 조회하고, 조회 결과를 근거로 답변·SQL·결과 표·차트 설정을 돌려준다. 요구사항과 설계는 [`docs/SPEC.md`](../../docs/SPEC.md)에 있다.

## 준비물

- Node 24.9 이상, pnpm
- Docker(PostgreSQL 16 컨테이너)
- `apps/api/.env` — `.env.example`을 복사해 값을 채운다.
    - `ANTHROPIC_API_KEY`: Claude API 키
    - `MOLIT_API_KEY`: 공공데이터포털 「국토교통부_아파트 매매 실거래가 상세 자료」(15126468) 활용 신청 후 받은 **인코딩된** 서비스 키(그대로 붙여 넣는다)
    - `DATABASE_URL`·`DATABASE_READONLY_URL`: 예시 값 그대로 쓰면 된다
    - `LLM_MODEL`(기본 `claude-haiku-5-5`)·`LLM_EFFORT`(기본 `medium`)

## 실행

저장소 루트에서:

```bash
pnpm install
docker compose up -d db                 # localhost:5435, 개발 DB apt_eolma와 테스트 DB apt_eolma_test
pnpm --filter api db:migrate            # 테이블 3개와 읽기 전용 계정 apt_reader
```

데이터는 둘 중 하나를 넣는다.

```bash
# (가) 가짜 샘플 데이터: 마포·용산·성동·강남 × 2024-12~2026-11, 384행. API 키 없이 바로 써 볼 때
pnpm --filter api db:seed

# (나) 실제 실거래가: 서울 25개구 × 지정한 월. 구·월마다 국토부 API를 페이지 끝까지 부른다
pnpm --filter api ingest --from 2024-12 --to 2026-12
```

- 적재는 구·월 단위로 "지우고 다시 넣기"다. 같은 기간을 다시 실행해도 행 수가 같고, 그사이 해제된 거래는 빠진다.
- 실패한 구·월(네트워크 오류·불완전한 응답 등)은 기존 행을 그대로 두고 끝에 목록을 찍은 뒤 exit code 1로 끝난다. 같은 명령을 다시 실행하면 된다.
- 실거래는 계약 후 30일 안에 신고하므로 최근 한두 달은 덜 찬 숫자다. 나중에 그 달만 다시 적재하면 채워진다.
- (가)와 (나)를 같은 기간에 섞지 않는다. 실제 적재는 그 구·월의 샘플 행도 지우고, `db:seed`를 다시 돌리면 샘플 행이 실제 데이터 옆에 다시 들어간다.

서버:

```bash
pnpm --filter api build && pnpm --filter api start   # http://localhost:3000
```

## API

| 요청                                              | 응답                                               |
| ------------------------------------------------- | -------------------------------------------------- |
| `POST /conversations`                             | 201 `{ id }`                                       |
| `POST /conversations/:id/messages` `{ question }` | 201 `{ answer, sql, columns, rows, chart, usage }` |

- `sql`·`rows`는 Claude가 마지막으로 성공한 조회의 SQL과 결과(최대 1000행)다. `chart`는 `{ type: "line" \| "bar", x, y }` 또는 `null`.
- 같은 대화의 이전 질문 최대 10개를 이력으로 함께 보낸다(후속 질문 「그럼 성동구는?」).
- 조회 없이 답하려 하거나 도구 호출 한도(SQL 3번)를 넘으면 안내문과 `sql: null`을 준다. Claude API 장애면 503.
- question이 비었거나 500자를 넘으면 400, 없는 대화면 404.

## 시나리오 예시

서버를 띄운 뒤(기본 포트 3000):

```bash
# 대화 하나를 만들고 id를 받는다
ID=$(curl -s -X POST localhost:3000/conversations | jq -r .id)

# 시나리오 1: 단순 집계
curl -s -X POST localhost:3000/conversations/$ID/messages \
  -H 'Content-Type: application/json' -d '{"question":"작년 마포구 84㎡ 평균 거래가는?"}' | jq

# 시나리오 2: 같은 대화에서 후속 질문(앞 질문의 기간·면적 조건을 이어받는다)
curl -s -X POST localhost:3000/conversations/$ID/messages \
  -H 'Content-Type: application/json' -d '{"question":"그럼 성동구는?"}' | jq

# 시나리오 3: 지역 별칭과 상승률 기본값(새 대화에서)
ID=$(curl -s -X POST localhost:3000/conversations | jq -r .id)
curl -s -X POST localhost:3000/conversations/$ID/messages \
  -H 'Content-Type: application/json' -d '{"question":"마용성 중에 제일 많이 오른 곳은?"}' | jq

# 시나리오 4: 차트용 데이터
ID=$(curl -s -X POST localhost:3000/conversations | jq -r .id)
curl -s -X POST localhost:3000/conversations/$ID/messages \
  -H 'Content-Type: application/json' -d '{"question":"강남구 월별 거래량 추이 보여줘"}' | jq
```

### 실제 데이터로 확인한 결과

2026-12-16, 실제 실거래가(서울 25개구 × 2024-12~2026-12, 14만여 행)와 `claude-haiku-5-5`(effort `medium`)로 물었다. 답변의 숫자는 모두 응답 `rows`와 같았다.

| 시나리오                       | 답변 요지                                                                                                                                                                       | 실행한 SQL(요약)                                                                        | rows · chart                                      | LLM 호출 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------- | -------- |
| 1. 작년 마포구 84㎡ 평균       | 2025년 전용 84~85㎡ 미만 평균 약 16억 2,127만 원, 1,461건. 계산 기준을 함께 적음                                                                                                | `AVG(deal_amount)`, `sgg_name = '마포구'`, 면적 `>= 84 AND < 85`, 2025-01-01~12-31      | 1행 · null                                        | 2번      |
| 2. 그럼 성동구는?              | 같은 조건으로 약 16억 9,001만 원, 1,599건. 마포구보다 약 6,874만 원 높다(마포구 수치는 이력에서 인용)                                                                           | 같은 조건에 `sgg_name = '성동구'`만 바꿈                                                | 1행 · null                                        | 2번      |
| 3. 마용성 중 제일 많이 오른 곳 | 성동구. ㎡당 평균가가 직전 12개월 2,060만 → 최근 12개월 2,371만 원(+15.1%). 용산 +9.5%, 마포 +2.2%. "거래 사례 기준 변화이며 실제 집값이 그만큼 올랐다고 단정할 수 없다"고 적음 | 세 구를 한 SQL에서 `CASE`로 최근·직전 12개월로 나눠 `AVG(deal_amount / exclusive_area)` | 6행 · null                                        | 2번      |
| 4. 강남구 월별 거래량 추이     | 최근 12개월(2025-12-17~2026-12-16) 월별 건수. 4·5월이 가장 많고 8월이 가장 적음. 첫 달·마지막 달은 일부 기간만 들어갔다고 적음                                                  | `to_char(date_trunc('month', deal_date))`별 `COUNT(*)`                                  | 13행 · `{ type: line, x: month, y: trade_count }` | 2번      |

- 프롬프트 캐시: 첫 질문에서 2,318토큰을 캐시에 쓰고, 이후 질문은 호출마다 그만큼 캐시에서 읽었다.
- 시나리오 3의 거래 건수는 최근 12개월이 직전 12개월보다 크게 적다(성동구 1,425건 대 4,217건). 실제 데이터가 그렇다. 표본이 적은 기간의 평균이라는 점은 답변에 따로 적히지 않았다.
- 최근 한두 달은 신고가 덜 끝난 숫자다(시나리오 4의 2026-11·12). Claude는 마지막 달이 일부 기간이라는 점은 적었지만 신고 지연은 언급하지 않았다.

## 검사

```bash
./check.sh   # 저장소 루트. DB 컨테이너 기동 → 타입 검사 → lint → 단위 → e2e
```

자동 테스트는 가짜 Claude·가짜 국토부 클라이언트만 쓴다(비용 0원). 실제 Claude 응답은 `test/fixtures/claude/`의 녹화를 재생해 확인한다.
