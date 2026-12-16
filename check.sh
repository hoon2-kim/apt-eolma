#!/usr/bin/env bash
# DB 기동 → 타입 검사 → lint → 단위 테스트 → e2e. 테스트는 .env 대신 테스트 DB를 쓴다.
set -euo pipefail
cd "$(dirname "$0")"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || (a === 24 && b >= 9) ? 0 : 1)' \
    || { echo "Node 24.9 이상이 필요합니다(현재 $(node -v)). .node-version을 보세요."; exit 1; }
docker compose up -d --wait db >/dev/null 2>&1 || { echo "DB 기동 실패: docker compose up -d db 출력을 확인하세요"; exit 1; }
export DATABASE_URL=postgres://apt:apt@localhost:5435/apt_eolma_test
export DATABASE_READONLY_URL=postgres://apt_reader:apt_reader@localhost:5435/apt_eolma_test
pnpm --silent --filter api typecheck
pnpm --silent --filter api lint
pnpm --silent --filter api test
pnpm --silent --filter api test:e2e
