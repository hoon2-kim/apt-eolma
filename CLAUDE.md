# apt-eolma

서울 아파트 실거래가를 자연어로 묻는 text-to-SQL 대화 API(NestJS + Claude). 요구사항·설계·폴더 구조는 `docs/SPEC.md`, 작업 순서와 진행 상황은 `docs/TASKS.md`가 기준이다.

## 명령
- 전체 검사: `./check.sh` (DB 컨테이너 기동 → 타입 검사 → lint → 단위 → e2e). 끝났다고 말하기 전에 반드시 통과시킨다.
- 파일 하나 lint: `./check-file.sh <파일>`
- 테스트 하나만: `pnpm --filter api test -- <패턴>`. e2e는 DB 주소가 있어야 한다(없으면 전부 실패): `DATABASE_URL=postgres://apt:apt@localhost:5435/apt_eolma_test DATABASE_READONLY_URL=postgres://apt_reader:apt_reader@localhost:5435/apt_eolma_test pnpm --filter api test:e2e -- <패턴>`
- 포맷: `pnpm --filter api format`
- DB: `docker compose up -d db` → `pnpm --filter api db:migrate` → `pnpm --filter api db:seed`(가짜 샘플 데이터)
- 서버: `pnpm --filter api build && pnpm --filter api start`
- 도구는 `npx` 대신 `pnpm exec`로 실행한다. 패키지 설치는 사용자 승인을 받는다.

## 알아 둘 것
- Nest 12·Kysely 0.29는 ESM 전용이다. 소스는 CommonJS로 두고 Node 24의 require(esm)으로 불러온다. 그래서 Jest는 `--experimental-vm-modules`로 돈다(package.json 스크립트에 있음). Node는 24.9 이상이 필요하다.
- TypeScript는 `~5.9`에 고정한다. ts-jest가 TS 7을 지원하지 않는다.
- DB는 `localhost:5435`이고, 개발 DB는 `apt_eolma`, 테스트 DB는 `apt_eolma_test`다. `check.sh`가 테스트 DB 주소를 넣어 준다.
- 비밀값은 `apps/api/.env`(gitignore됨)에 있다. 읽거나 커밋하지 않는다. 키 이름은 `.env.example`에 있다.
- 이미 적용한 마이그레이션은 고치지 않는다. 바꿀 것이 있으면 새 번호 파일을 만든다.
- 실제 Claude 응답 녹화는 `apps/api/test/fixtures/claude/`에 있고 `pnpm --filter api record:claude <이름> "<질문>"`으로 만든다(실제 호출이라 비용이 든다). 재생 e2e가 이 녹화를 쓰므로 요청 모양(이력·도구·messages)을 바꾸면 다시 녹화한다.

## 규칙
- 자동 테스트는 가짜 LLM(`test/fakes/`)으로만 돌린다. 실제 Claude 호출은 수동 확인할 때만 한다(비용이 든다).
- `run_sql`은 읽기 전용 계정(`DATABASE_READONLY_URL`) 풀로만 실행한다. SQL 검사(`SqlGuard`)를 약하게 바꾸지 않는다.
- 작업은 `/next`로 하나씩 진행한다. 코드를 바꿀 때는 실패하는 테스트를 먼저 쓴다.
- 커밋 전에 `git status`를 보고, 내가 바꾸지 않은 파일(사용자가 직접 고친 파일 등)은 커밋에서 뺀다.
- 커밋은 Conventional Commits 형식으로 쓰고 설명은 한글로 쓴다. 제목에 작업 번호(T)·요구사항 ID(R)를 넣지 않는다.

## 코드 스타일
- 포맷(중괄호·들여쓰기)은 ESLint·Prettier가 강제한다. 그 밖에 빽빽하게 쓰지 않는다: 단계 사이에 빈 줄을 두고, 긴 체이닝 대신 중간 변수나 작은 함수로 나눈다.
- 주석은 인수인계 문서처럼 쓴다. 파일 맨 위에는 이 파일이 하는 일과 누가 부르는지를, 규칙에는 왜 그런지 예시와 함께, 그리고 바꾸면 무엇이 깨지는지를 적는다. 처음 나오는 용어는 풀어 쓴다.
- 주석에 SPEC 요구사항 번호(R7)나 작업 번호(T3)는 적지 않는다.
