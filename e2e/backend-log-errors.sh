#!/usr/bin/env bash
# Prints how many error lines the ordpool backend logged in this lane, and the
# lines themselves. Run it in every lane that starts the backend, after the
# tests and before the step that removes the stack (a removed container has no
# logs to read), whether the lane passed or failed (GitHub Actions:
# `if: always()`):
#
#   - name: Backend error lines
#     if: always()
#     run: bash node_modules/ordpool-sdk/e2e/backend-log-errors.sh
#
#   backend-log-errors.sh [container]
#
# The container defaults to the regtest stack's backend,
# ${E2E_PREFIX:-ordpool-e2e}-ordpool-backend (e2e/docker-compose.regtest.yml).
#
# An error line is one the backend's logger wrote at priority `err`. Its format
# is `<timestamp> [<pid>] ERR: <message>` (backend/src/logger.ts,
# `priority.toUpperCase()`), so the match is the literal `] ERR:`.
#
# It only reports: a lane with error lines still passes. It exits non-zero only
# when it cannot read the logs at all, for example a wrong container name,
# because then the count would be a number nobody measured. DOCKER names the
# docker binary (default `docker`).
set -euo pipefail

container="${1:-${E2E_PREFIX:-ordpool-e2e}-ordpool-backend}"
docker_bin="${DOCKER:-docker}"

if ! logs="$("$docker_bin" logs "$container" 2>&1)"; then
  echo "backend-log-errors: could not read the logs of ${container}:" >&2
  echo "$logs" >&2
  exit 1
fi

errors="$(printf '%s\n' "$logs" | command grep -F '] ERR:' || true)"
if [ -z "$errors" ]; then
  echo "backend-log-errors: ${container}: 0 error lines"
  exit 0
fi
count="$(printf '%s\n' "$errors" | command grep -c '')"
echo "backend-log-errors: ${container}: ${count} error lines"
printf '%s\n' "$errors"
