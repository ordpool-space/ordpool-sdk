#!/usr/bin/env bash
# check-core-zmq.sh <container>
#
# Fails unless the log of this rbitcoin says that it subscribed to what
# bitcoind reports as removed (--core-zmq-sequence), and prints every line about
# it and about the mempool comparison. Without a connection rbitcoin only
# retries, so the specs would pass and prove nothing about it.
set -euo pipefail

log="$(docker logs "$1" 2>&1)"
grep -E 'core removals:|mempool check against' <<<"$log" || true
if ! grep -qF 'core removals: subscribed to' <<<"$log"; then
  echo "check-core-zmq: $1 never subscribed to bitcoind's removals" >&2
  exit 1
fi
