#!/usr/bin/env bash
# The wallet and its host, built against the stand-in network.
set -euo pipefail
cd "$(dirname "$0")/../.."
NEXT_PUBLIC_WALLET_RP_ID=localhost \
NEXT_PUBLIC_WALLET_SEEDS="http://127.0.0.1:8591,http://localhost:8591" \
NEXT_PUBLIC_WALLET_SECOND_RPC="http://localhost:8591" \
NEXT_PUBLIC_WALLET_SPONSOR_URL="http://localhost:8591/sponsor" \
  corepack pnpm --filter @tenzro/web build:host
