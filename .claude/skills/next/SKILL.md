---
name: next
description: docs/TASKS.md에서 아직 안 끝난 첫 작업 하나를 테스트 먼저 방식으로 끝내고 자동 커밋한다. 모든 작업이 끝나면 검토 후 PR을 연다. 스펙 주도 작업의 한 바퀴. 반복하려면 /next를 다시 부르거나 /loop /next로 돌린다.
effort: medium
disable-model-invocation: true
---

# /next: 작업 하나 = 루프 한 바퀴

끄기: 프로젝트 CLAUDE.md에 "자동 커밋 끔"이 있으면 4단계의 커밋을, "자동 PR 끔"이 있으면 5단계의 push·PR을 건너뛰고 제안만 한다.

## 1. 고르기
- docs/TASKS.md와 docs/SPEC.md를 읽는다. 둘 중 하나라도 없으면 멈추고 `/spec`을 먼저 하라고 알린다.
- 레포 규칙을 먼저 본다. `.github/pull_request_template.md`(또는 `.github/PULL_REQUEST_TEMPLATE/`), `CONTRIBUTING.md`, commitlint 설정(`commitlint.config.*`, `.commitlintrc*`)이 있으면 아래 기본값 대신 그 규칙을 따른다.
- 보통 `/spec`이 기능 브랜치를 이미 만들어 두었다. 레포 기본 브랜치(`gh repo view --json defaultBranchRef -q .defaultBranchRef.name`, 알 수 없으면 main) 위에 있을 때만 `git switch -c <type>/<짧은-영문-설명>`(예: `feat/todo-crud`)으로 만든다.
- 체크되지 않은 첫 작업 하나만 잡는다. 다른 작업은 건드리지 않는다.
- 작업이 SPEC과 맞지 않거나 너무 크면, 고치지 말고 멈춘 뒤 TASKS.md를 어떻게 바꿀지 제안한다.

## 2. 테스트 먼저
- 작업에 달린 요구사항의 인수 조건을 테스트로 쓴다. 테스트 이름은 동작을 설명하는 문장으로 쓴다(예: `it('토큰이 없으면 401을 준다')`). 요구사항 ID와 테스트의 대응은 TASKS에 남는다.
- 테스트를 돌려 **실패하는 것을 확인**한다. 실패 출력 한 줄을 기록해 둔다.
- 검사 명령 만들기처럼 테스트할 대상이 없는 작업이면, 끝 조건을 그대로 확인한다.

## 3. 구현
- 테스트를 통과시키는 데 필요한 만큼만 쓴다. SPEC에 없는 기능은 넣지 않는다.
- `./check.sh`가 통과할 때까지 고친다. 고칠 수 없는 이유가 생기면 멈추고 보고한다.
- 테스트를 약하게 만들거나 assert를 지워서 통과시키지 않는다. 테스트가 틀렸다고 보이면 멈추고 보고한다.
- 도구는 `npx` 대신 `pnpm exec`/`npm exec`로 실행한다. `npx`와 패키지 설치는 사용자 승인을 묻게 되어 있다.

## 4. 닫기
- TASKS.md에서 그 작업을 `[x]`로 바꾼다. 결정이나 발견한 사실이 있으면 작업 줄 아래에 한 줄로 남긴다.
- 자동 커밋: `./check.sh`가 통과한 뒤에만 한다.
  - 먼저 `git status --short`를 본다. `.env`, 키·인증서 파일(`*.pem`, `*.key`), 토큰이 든 파일이 보이면 커밋하지 말고 멈춘 뒤 보고한다.
  - 문제가 없으면 이 작업에서 내가 바꾼 파일만 경로를 지정해 `git add`하고 커밋한다. 사용자가 직접 고친 파일은 넣지 않는다(`git add -A` 금지: 남의 변경이 섞인다). 작업 하나 = 커밋 하나다. 형식은 Conventional Commits이고 설명은 한글로 쓴다:
    ```
    feat(api): 할 일 생성 API 추가

    제목만으로 이유가 드러나지 않을 때만, 왜 바꿨는지 1~3줄
    ```
    - type: feat, fix, refactor, test, docs, chore, perf, build, ci
    - scope: 바뀐 앱이나 모듈(모노레포면 api, web, shared). 여러 곳이면 생략한다.
    - 제목은 50자 안팎, "~추가/~수정/~삭제"처럼 끝내고 마침표를 찍지 않는다. 작업 번호(T)와 요구사항 ID(R)는 넣지 않는다. 그 대응은 TASKS.md에 있다.
  - 커밋 메시지와 주석에는 코드가 왜 이런지만 쓴다. 요청 내용이나 대화 이야기는 쓰지 않는다.
- 보고는 세 줄로 한다: 무엇을 했는가 / 검사 결과(명령과 종료 코드) / 커밋 해시와 다음 작업.

## 5. 모든 작업이 끝났을 때
- TASKS.md에 `[ ]`가 남지 않았으면 [pr.md](pr.md)를 읽고 따른다(review 에이전트 검토 → PR). 머지는 하지 않는다.
