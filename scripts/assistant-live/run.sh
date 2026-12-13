#!/bin/sh
# Runs ONE synthetic investigation case through MGM's real assistant harness and the
# real Messages API adapter, with a maintainer's own key, and prints closed codes and
# counts only. Opt-in and local (#133 A3-12, ADR-009 decision 5): not run by `npm test`,
# by CI or by any workflow, and it spends real money and sends the case's synthetic
# readings to the model provider. See docs/agent-evaluation.md, "Trying one case".
#
#   MGM_ANTHROPIC_API_KEY=<your own key> MGM_LIVE_CONFIRM=send-synthetic-case \
#     sh scripts/assistant-live/run.sh [C01..C24]
#
# It refuses to start, printing a closed code and nothing else, when:
#   no_key            MGM_ANTHROPIC_API_KEY is unset or blank
#   not_confirmed     MGM_LIVE_CONFIRM is not exactly send-synthetic-case
#   in_ci             CI is set: no model credential is ever used in CI
#   unknown_case      the case is not one of the investigation cases
# It never prints the key, a prompt, a tool answer or the model's text.
set -eu

refuse() {
  printf 'assistant-live: refused: %s\n' "$1"
  exit 2
}

[ -z "${CI:-}" ] || refuse in_ci
[ -n "${MGM_ANTHROPIC_API_KEY:-}" ] || refuse no_key
[ "${MGM_LIVE_CONFIRM:-}" = "send-synthetic-case" ] || refuse not_confirmed

case_id="${1:-${MGM_LIVE_CASE:-C17}}"
case "$case_id" in
  C0[1-9]|C1[0-9]|C2[0-4]) ;;
  *) refuse unknown_case ;;
esac

cd "$(dirname "$0")/../.."
MGM_LIVE_CASE="$case_id" VITE_CONFIG_NATIVE_IGNORE_WARNING=true \
  exec npx vitest run --config scripts/assistant-live/vitest.config.ts --reporter=dot --silent=false
