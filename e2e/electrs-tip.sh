# Sourced by regtest-bootstrap.sh and consumer-environment-bootstrap.sh.
#
# wait_for_electrs_tip <electrs url> <height> <block hash>
#
# Returns once electrs reports <height> or more on /blocks/tip/height AND
# answers 200 on /block/<block hash>/txids. ordpool-electrs Indexer::update
# (src/new_index/schema.rs) applies a block's header, which the height
# endpoint reads, before it writes the block's transactions, so the height
# alone can stand while /tx/<txid> for a transaction in that block still
# answers 404. On timeout it prints what was missing last and returns 1.
#
# ELECTRS_TIP_WAIT_ATTEMPTS (default 30) polls, one second apart.
wait_for_electrs_tip() {
  local url="$1" height="$2" hash="$3"
  local attempts="${ELECTRS_TIP_WAIT_ATTEMPTS:-30}"
  local last="no answer yet" tip status i
  for ((i = 1; i <= attempts; i++)); do
    if tip="$(curl -sf "$url/blocks/tip/height")"; then
      if [ "$tip" -ge "$height" ]; then
        status="$(curl -s -o /dev/null -w '%{http_code}' "$url/block/$hash/txids")" || status="no connection"
        if [ "$status" = "200" ]; then return 0; fi
        last="GET /block/$hash/txids -> HTTP $status"
      else
        last="tip height $tip"
      fi
    else
      last="GET /blocks/tip/height failed"
    fi
    if [ "$i" -lt "$attempts" ]; then sleep 1; fi
  done
  echo "electrs didn't serve block $height ($hash) after $attempts polls; last: $last" >&2
  return 1
}
