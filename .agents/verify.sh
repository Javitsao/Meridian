#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH:-}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/4] TypeScript typecheck"
pnpm typecheck

echo "==> [2/4] ESLint"
pnpm lint

echo "==> [3/4] Automated tests (Vitest)"
pnpm test

echo "==> [4/4] Production build"
pnpm build

echo "==> Meridian verification gate: ALL CHECKS PASSED"
