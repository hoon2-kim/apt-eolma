#!/usr/bin/env bash
# 파일 하나 lint·포맷 검사. apps/api의 .ts 파일만 검사하고 나머지는 통과시킨다.
set -euo pipefail
cd "$(dirname "$0")"
file="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
case "$file" in
  "$PWD"/apps/api/*.ts) cd apps/api && pnpm --silent exec eslint "$file" && pnpm --silent exec prettier --check --log-level warn "$file" ;;
esac
