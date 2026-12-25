#!/usr/bin/env bash
# Downloads the rbitcoin build that build-pins.env names, and prints the
# directory that holds its `rbitcoin-node`: the build context (RBITCOIN_DIR) of
# the `rbitcoin` service in docker-compose.regtest.yml.
#
# The archive is a public release of ordpool-space/rbitcoin, read without a
# login. Its sha256 is compared before anything is unpacked, then the one
# program is unpacked into a new, empty directory and compared too. Any
# difference ends the script with an error and prints no directory.
#
# Usage: RBITCOIN_DIR="$(e2e/fetch-rbitcoin.sh)"

set -euo pipefail

# shellcheck source=build-pins.sh
. "$(dirname "${BASH_SOURCE[0]}")/build-pins.sh"

# The containers run on the machine's own architecture.
case "$(uname -m)" in
  x86_64 | amd64) arch=x86_64 archive_sha="$RBITCOIN_X86_64_ARCHIVE_SHA256" node_sha="$RBITCOIN_X86_64_NODE_SHA256" ;;
  aarch64 | arm64) arch=aarch64 archive_sha="$RBITCOIN_AARCH64_ARCHIVE_SHA256" node_sha="$RBITCOIN_AARCH64_NODE_SHA256" ;;
  *) echo "fetch-rbitcoin: no rbitcoin build for $(uname -m)" >&2; exit 1 ;;
esac

tag="test-build-${RBITCOIN_SHA:0:12}"
name="rbitcoin-$tag-$arch-linux-musl"
base="${RBITCOIN_RELEASES:-https://github.com/ordpool-space/rbitcoin/releases/download}"

# compare <file> <expected sha256> <what it is>
compare() {
  local actual
  actual="$(openssl dgst -sha256 -r "$1" | cut -d' ' -f1)"
  if [ "$actual" != "$2" ]; then
    echo "fetch-rbitcoin: $3 has sha256 $actual, build-pins.env pins $2" >&2
    return 1
  fi
}

work="$(mktemp -d "${TMPDIR:-/tmp}/rbitcoin.XXXXXX")"
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 5 --retry-connrefused -o "$work/archive.tar.gz" "$base/$tag/$name.tar.gz"
compare "$work/archive.tar.gz" "$archive_sha" "$name.tar.gz"

mkdir "$work/context"
tar -xzf "$work/archive.tar.gz" -C "$work/context" --strip-components=1 "$name/rbitcoin-node"
compare "$work/context/rbitcoin-node" "$node_sha" "rbitcoin-node of $name"

rm "$work/archive.tar.gz"
trap - EXIT
echo "$work/context"
