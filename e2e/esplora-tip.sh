# Sourced by regtest-bootstrap.sh and consumer-environment-bootstrap.sh.
#
# wait_for_esplora_tip <esplora url> <height> <block hash>
#
# Returns once the Esplora server reports <height> or more on /blocks/tip/height AND
# answers 200 on /block/<block hash>/txids. ordpool-electrs Indexer::update
# (src/new_index/schema.rs) applies a block's header, which the height
# endpoint reads, before it writes the block's transactions, so the height
# alone can stand while /tx/<txid> for a transaction in that block still
# answers 404. On timeout it prints what was missing last and returns 1.
#
# ESPLORA_TIP_WAIT_ATTEMPTS (default 30) polls, one second apart.
wait_for_esplora_tip() {
  local url="$1" height="$2" hash="$3"
  local attempts="${ESPLORA_TIP_WAIT_ATTEMPTS:-30}"
  local last="no answer yet" tip status i
  for ((i = 1; i <= attempts; i++)); do
    if tip="$(curl -sf "$url/blocks/tip/height")"; then
      if [ "$tip" -ge "$height" ]; then
        status="$(curl -s -o /dev/null -w '%{http_code}' "$url/block/$hash/txids")" || status="no connection"
        if [ "$status" = "200" ]; then tell_esplora_server "$url"; return; fi
        last="GET /block/$hash/txids -> HTTP $status"
      else
        last="tip height $tip"
      fi
    else
      last="GET /blocks/tip/height failed"
    fi
    if [ "$i" -lt "$attempts" ]; then sleep 1; fi
  done
  echo "the Esplora server didn't serve block $height ($hash) after $attempts polls; last: $last" >&2
  return 1
}

# tell_esplora_server <esplora url>
#
# Prints which server the stack asks (ESPLORA_SERVER, rbitcoin when unset) and
# proves it: asked for the status of a block nobody knows, rbitcoin answers 404
# and electrs 200 (e2e/chain/esplora-differences.ts). Another answer means that
# another server listens there, and the bootstrap ends with status 1.
tell_esplora_server() {
  local url="$1" chosen="${ESPLORA_SERVER:-rbitcoin}" want status
  case "$chosen" in
    rbitcoin) want=404 ;;
    electrs) want=200 ;;
    *) echo "ESPLORA_SERVER=$chosen is no Esplora server of the stack, use rbitcoin or electrs" >&2; return 1 ;;
  esac
  status="$(curl -s -o /dev/null -w '%{http_code}' "$url/block/$(printf '11%.0s' {1..32})/status")" || status="no connection"
  if [ "$status" != "$want" ]; then
    echo "$url is not $chosen: the status of an unknown block answers $status, $chosen answers $want" >&2
    return 1
  fi
  echo "Esplora server: $chosen at $url" >&2
}
