#!/usr/bin/env bash
# AURA 39314-R1 (M-39314-1) -- CI wrapper that verifies a guarded suite COMPLETED, independently of its exit code.
#
#   test/runCompleteSuite.sh <suite-name> <command> [args...]
#
# Passes only when ALL hold:
#   1. the command exits 0;
#   2. its output contains the sentinel line  "SUITE-COMPLETE <suite-name> cases=<n>/<n>"  (n identical: every
#      declared case ran; printed by test/suiteIntegrity.ts only on completion);
#   3. its output contains a summary line "<N> passed, 0 failed" with N >= 1;
#   4. its output contains no line starting with "FAIL".
# A suite that exits 0 early (an unresolved await that drains the event loop, or an explicit exit) has no sentinel
# and fails here even though its process "succeeded".
set -uo pipefail
name="${1:?suite name}"; shift
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
fail() { echo "::error::run-complete-suite ${name}: $1"; exit 1; }
[ "$status" -eq 0 ] || fail "command exited ${status}"
sentinel="$(grep -E "^SUITE-COMPLETE ${name} cases=[0-9]+/[0-9]+$" "$log" | tail -1)"
[ -n "$sentinel" ] || fail "completion sentinel missing (the suite did not reach its end)"
ran="${sentinel##*cases=}"; [ "${ran%/*}" = "${ran#*/}" ] || fail "not every declared case ran (${ran})"
grep -qE '^[1-9][0-9]* passed, 0 failed$' "$log" || fail "no '<N> passed, 0 failed' summary"
! grep -qE '^FAIL' "$log" || fail "output contains FAIL lines"
echo "run-complete-suite ${name}: COMPLETE (${ran} cases)"
