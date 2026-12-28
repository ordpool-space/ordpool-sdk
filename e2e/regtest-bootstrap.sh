#!/usr/bin/env bash
# Bring up bitcoind + rbitcoin (regtest) and mine 101 blocks so the
# coinbase rewards mature. Prints a regtest funder keypair (address +
# WIF) on stdout (as JSON) so the E2E suite can pick them up.
#
# The stack runs in a machine-wide slot (e2e/stack-slot.sh): its host ports and
# compose project come from the slot, and no more than ORDPOOL_E2E_MAX_STACKS
# stacks run at once. The JSON carries the slot and its environment (`env`),
# which the specs need to reach this stack.
#
# Usage:
#   node scripts/e2e-slots.mjs run -- bash -c './e2e/regtest-bootstrap.sh && npm run test:e2e:regtest'
#       (slot, stack, specs and teardown in one command)
#   ./e2e/regtest-bootstrap.sh
#       (acquires a slot of its own; the stack keeps it until
#        `node scripts/e2e-slots.mjs down <slot> --force`)
#   eval $(./e2e/regtest-bootstrap.sh | jq -r '"export REGTEST_FUNDED_ADDR=" + .address + " REGTEST_FUNDED_WIF=" + .wif')
#
# ESPLORA_SERVER=electrs starts electrs too and asks it instead of rbitcoin.
#
# Profiles beyond bitcoind + rbitcoin come from compose's own COMPOSE_PROFILES,
# e.g. COMPOSE_PROFILES=cat21-ord,ord-stock,ordpool-backend.

set -euo pipefail

# shellcheck source=stack-slot.sh
. "$(dirname "$0")/stack-slot.sh"
use_stack_slot regtest

COMPOSE="docker compose -f $(dirname "$0")/docker-compose.regtest.yml"

# The electrs, cat21-ord and ordpool checkouts the compose builds from, compared with
# build-pins.env. Paths as the compose resolves them: relative to e2e/.
# shellcheck source=build-pins.sh
. "$(dirname "$0")/build-pins.sh"
if [ "$ESPLORA_SERVER" = electrs ]; then
  check_build_pin ordpool-electrs "${ELECTRS_SRC:-$(dirname "$0")/../../ordpool-electrs}" "$ORDPOOL_ELECTRS_SHA"
  export COMPOSE_PROFILES="${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}electrs"
fi
check_build_pin cat21-ord "${CAT21_ORD_SRC:-$(dirname "$0")/../../cat21-ord}" "$CAT21_ORD_SHA"
check_build_pin ordpool "${ORDPOOL_SRC:-$(dirname "$0")/../../ordpool}" "$ORDPOOL_SHA"
BITCOIND_CONTAINER="$REGTEST_BITCOIND_CONTAINER"
RPC="docker exec $BITCOIND_CONTAINER bitcoin-cli -regtest -rpcuser=ordpool -rpcpassword=ordpool"
# The wallet name these helpers spend from. A consumer stack brings this
# compose up under its own project prefix, so the name must match what its
# regtest-helpers use (REGTEST_WALLET there).
WALLET="${REGTEST_WALLET:-ordpool-e2e}"

# --- bring containers up if not already running ---
if ! docker ps --format '{{.Names}}' | grep -qx "$BITCOIND_CONTAINER"; then
  if [ -z "${RBITCOIN_DIR:-}" ]; then
    RBITCOIN_DIR="$("$(dirname "$0")/fetch-rbitcoin.sh")"
    export RBITCOIN_DIR
  fi
  $COMPOSE up -d >&2
fi

# --- wait for bitcoind RPC to respond ---
for _ in $(seq 1 30); do
  if $RPC getblockchaininfo >/dev/null 2>&1; then break; fi
  sleep 1
done
$RPC getblockchaininfo >/dev/null

# --- bitcoind wallet for mining + funding sends ---
# A descriptor wallet (the only kind Bitcoin Core 29+ can create — the
# legacy/BDB backend was removed). It owns the mined coinbases the SDK
# specs spend from; it does NOT hold the funder signing key below.
$RPC -named createwallet wallet_name="$WALLET" load_on_startup=true >/dev/null 2>&1 || \
  $RPC loadwallet "$WALLET" >/dev/null 2>&1 || true

MINING_ADDR=$($RPC -rpcwallet="$WALLET" getnewaddress)

# --- funder keypair the SDK specs sign with ---
# Supplied as a fixed regtest keypair instead of dumped from bitcoind:
# descriptor wallets can't export a WIF and legacy wallets are gone on
# Core 29+. The specs derive the funder pubkey from this WIF and fund
# pubkey-derived addresses from the wallet's coinbases, then sign with
# the WIF. Throwaway regtest-only key (deterministic, zero real value).
ADDR="bcrt1qw5pw5evmamu6dm5qze7a8yg07wmamvzpq3huc3"
WIF="cNvr6PMcpe862cZuaxP4kqMDodEUxLXSW7DGxW6c7PiYTZ5sWQcK"

# --- mine 101 blocks to mature the coinbase ---
TIP=$($RPC getblockcount)
if [ "$TIP" -lt 101 ]; then
  NEEDED=$((101 - TIP))
  $RPC -rpcwallet="$WALLET" generatetoaddress "$NEEDED" "$MINING_ADDR" >/dev/null
fi

# --- and keep mining until the wallet actually has something to spend ---
# 101 blocks matures the first coinbase only if this chain started empty. A
# chain that has been run against before can sit above 101 with every mature
# coin already spent, and then every spec fails on "Insufficient funds" with
# nothing pointing at the wallet. Mine until there is a spendable balance, and
# say so loudly rather than handing the suite an empty wallet.
for _ in $(seq 1 20); do
  if [ "$($RPC -rpcwallet="$WALLET" getbalance | tr -d '.0')" != "" ]; then break; fi
  $RPC -rpcwallet="$WALLET" generatetoaddress 20 "$MINING_ADDR" >/dev/null
done
if [ "$($RPC -rpcwallet="$WALLET" getbalance | tr -d '.0')" = "" ]; then
  echo "regtest-bootstrap: wallet $WALLET has no spendable balance after mining; aborting" >&2
  exit 1
fi

# --- wait for the Esplora server to serve bitcoind's tip block, header and transactions ---
TIP=$($RPC getblockcount)
. "$(dirname "$0")/esplora-tip.sh"
wait_for_esplora_tip "http://localhost:${E2E_ESPLORA_HOST_PORT}" "$TIP" "$($RPC getblockhash "$TIP")"
# stdout is the JSON below.
bash "$(dirname "$0")/check-core-zmq.sh" "${E2E_PREFIX}-rbitcoin" >&2

# --- emit the credentials and the slot as JSON ---
BALANCE=$($RPC -rpcwallet="$WALLET" getbalance)
SLOT_ENV_JSON="$(node "$STACK_SLOTS_CLI" env --slot "$E2E_SLOT" --kind regtest --format json)"
jq -n \
  --arg address "$ADDR" \
  --arg wif "$WIF" \
  --arg balance "$BALANCE" \
  --arg tipHeight "$TIP" \
  --argjson slot "$E2E_SLOT" \
  --arg prefix "$E2E_PREFIX" \
  --argjson env "$SLOT_ENV_JSON" \
  '{ address: $address, wif: $wif, balance: $balance, tipHeight: $tipHeight, slot: $slot, prefix: $prefix, env: $env }'

if [ "$STACK_SLOT_ACQUIRED_HERE" = 1 ]; then
  echo "regtest-bootstrap: the stack holds slot $E2E_SLOT ($E2E_PREFIX) until it is torn down." >&2
  echo "  its environment, for the specs: eval \"\$(node $STACK_SLOTS_CLI env --slot $E2E_SLOT)\"" >&2
  echo "  tear it down:                   node $STACK_SLOTS_CLI down $E2E_SLOT --force" >&2
fi
