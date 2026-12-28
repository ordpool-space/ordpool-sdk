#!/usr/bin/env bash
# check-core-zmq.sh <container>
#
# Fails unless the log of this rbitcoin says that it subscribed to what
# bitcoind reports as removed (--core-zmq-sequence), and prints every line about
# it and about the mempool comparison. Without a connection rbitcoin only
# retries, so the specs would pass and prove nothing about it.
#
# Both bootstraps call it, so a stack without the connection does not start.
# CORE_ZMQ_WAIT_ATTEMPTS (default 30) looks at the log, one second apart.
set -euo pipefail

attempts="${CORE_ZMQ_WAIT_ATTEMPTS:-30}"
for ((i = 1; i <= attempts; i++)); do
  log="$(docker logs "$1" 2>&1)"
  if grep -qF 'core removals: subscribed to' <<<"$log"; then
    grep -E 'core removals:|mempool check against' <<<"$log"
    exit 0
  fi
  if [ "$i" -lt "$attempts" ]; then sleep 1; fi
done
grep -E 'core removals:|mempool check against' <<<"$log" || true
echo "check-core-zmq: $1 never subscribed to bitcoind's removals" >&2
exit 1
