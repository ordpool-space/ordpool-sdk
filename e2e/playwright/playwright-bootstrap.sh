#!/usr/bin/env bash
# Stage a Chrome extension at e2e/extensions/<wallet>/ for Playwright
# to load via --load-extension. Runs only in CI; do not execute
# locally (we don't run unverified browser-extension code on dev
# machines). The repo never commits the build output.
#
# Source-of-truth: private GitHub releases on ordpool-space/ordpool-sdk
# hold the published .crx files as assets. We mirror them ourselves
# because:
#   - Chrome Web Store update endpoint returns 404 for non-Chrome
#     callers; can't scrape it from CI.
#   - Vendor GH releases tag versions but ship no build artifacts.
#   - Building from source is gated (Xverse needs a private GH
#     Package Registry; others vary).
#
# Usage: bash playwright-bootstrap.sh <wallet>
#
# Supported wallets: xverse, unisat, leather, okx, phantom, wizz,
# alby, cat21wallet. Every wallet the matrix runs in CI can also be
# bootstrapped locally, so a dependency bump can be proven on a real
# signing path before it reaches CI.
# To bump a version: create a new release tagged
# <wallet>-extension-v<version> with the .crx attached on
# ordpool-space/ordpool-sdk, then edit the per-wallet block below, the
# sha256 of the file included.
#
# A file is unpacked only when it has the pinned sha256 and is signed with the
# key of the wallet's Chrome Web Store entry (signed-crx.mjs, which also says
# what that proves and what not). A file that fails stays out: report it.
#
# Environment, both optional, so that a repo using the package can run this
# script from node_modules:
#   WALLET_EXTENSION_DIR  the folder to unpack into (default
#                         ../extensions/<wallet> beside this script). It has to
#                         be missing, empty or made by this script.
#   WALLET_CRX_DIR        where the downloaded .crx is kept (default
#                         ../extensions/.crx/<wallet>). This is the folder for a
#                         CI cache: the file is checked and unpacked anew on
#                         every call, an unpacked folder is never trusted.
set -euo pipefail

WALLET="${1:-}"
if [ -z "$WALLET" ]; then
  echo "ERROR: usage: $0 <wallet>" >&2
  echo "       supported: xverse, unisat, leather, okx, phantom, wizz, alby, cat21wallet" >&2
  exit 2
fi

case "$WALLET" in
  xverse)
    VERSION="2.3.2"
    ASSET_NAME="xverse-v${VERSION}.crx"
    ASSET_SHA256="23c65dc7b218f3db538ee8670cb78ea0d19c3c4b64040f23de10e718f0a26ac3"
    EXTENSION_ID="idnnbdplmphpflfnlkomgpfbpcgelopg" # xverse.app/download
    ;;
  unisat)
    VERSION="1.7.15"
    ASSET_NAME="unisat-v${VERSION}.crx"
    ASSET_SHA256="ffb3d7ae0c5a58adac9ac39bc369704dc68dc95e166645b26b930859bb36fc3b"
    EXTENSION_ID="ppbibelpcjmhbdihakflkdcoccbgbkpo" # unisat.io/download
    ;;
  leather)
    VERSION="6.102.0"
    ASSET_NAME="leather-v${VERSION}.crx"
    ASSET_SHA256="af349170546eb707937a559918a1199ca1431b569e5f637518cf25336ce2c70e"
    EXTENSION_ID="ldinpeekobnhjjdofggfgjlcehhmanlj" # leather.io, README of leather-io/extension
    ;;
  okx)
    VERSION="4.1.0"
    ASSET_NAME="okx-wallet-v${VERSION}.crx"
    ASSET_SHA256="acd439c90f30ad62b83bc2ec922dd0b9e31d68e7330b59778e08183b17971cee"
    EXTENSION_ID="mcohilncbfahbmgdjkbpemcciiolgcge" # Chrome Web Store entry only, OKX's own pages do not name it
    ;;
  phantom)
    VERSION="26.16.0"
    ASSET_NAME="phantom-v${VERSION}.crx"
    ASSET_SHA256="899c918e6e896ae9034376d3be41a732e1e6d0403360b4dd59a506a26b67c066"
    EXTENSION_ID="bfnaelmomeimhlpmgjnjophhpkkoljpa" # phantom.com/download
    ;;
  wizz)
    VERSION="2.13.4"
    ASSET_NAME="wizz-wallet-v${VERSION}.crx"
    ASSET_SHA256="4499c0e9d5873d14aa8334549e19d1ca7f4d75e5b02e3475a1b428017befed42"
    EXTENSION_ID="ghlmndacnhlaekppcllcpcjjjomjkjpg" # docs.wizz.cash
    ;;
  alby)
    VERSION="3.14.2"
    ASSET_NAME="alby-bitcoin-wallet-v${VERSION}.crx"
    ASSET_SHA256="4be6bcd834018c95f7218b63a7d4993009fe610063b884bfa98e1766c4294a9a"
    EXTENSION_ID="iokeahhehimjnekafflcihljlcjccdbe" # README of getAlby/lightning-browser-extension
    ;;
  cat21wallet)
    # Cat21 Wallet is OUR wallet and it is under active development, so every
    # e2e suite in every repo builds it FROM THE LATEST SOURCES rather than
    # pinning a published binary. That is deliberate: a regression in the
    # wallet then surfaces in the next e2e run anywhere in the family, instead
    # of hiding until somebody cuts a release. A pinned .crx would test a
    # version nobody is developing against.
    #
    # Staged from an unpacked source build via CAT21_WALLET_LOCAL_DIST. The
    # version is read back from the built manifest, so the cache directory is
    # labelled with what was actually staged rather than a number that drifts
    # in this file.
    VERSION="from-source"
    ASSET_NAME=""
    ASSET_SHA256=""
    EXTENSION_ID=""
    ;;
  *)
    echo "ERROR: unknown wallet '$WALLET'. Supported: xverse, unisat, leather, okx, phantom, wizz, alby, cat21wallet." >&2
    exit 2
    ;;
esac

RELEASE_TAG="${WALLET}-extension-v${VERSION}"
REPO="ordpool-space/ordpool-sdk"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_DIR="${WALLET_EXTENSION_DIR:-${SCRIPT_DIR}/../extensions/${WALLET}}"
CRX_DIR="${WALLET_CRX_DIR:-${SCRIPT_DIR}/../extensions/.crx/${WALLET}}"
CRX_FILE="${CRX_DIR}/${ASSET_NAME}"

# Marks a folder this script made, the only kind it ever empties.
MARKER=".made-by-playwright-bootstrap"

fresh_extension_dir() {
  if [ -e "$EXT_DIR" ] && [ ! -f "$EXT_DIR/$MARKER" ] && [ -n "$(ls -A "$EXT_DIR")" ]; then
    echo "ERROR: ${EXT_DIR} holds files this script did not put there. Remove it, or name another folder in WALLET_EXTENSION_DIR." >&2
    exit 1
  fi
  rm -rf "$EXT_DIR"
  mkdir -p "$EXT_DIR"
  touch "$EXT_DIR/$MARKER"
}

# cat21wallet has no CRX release to download: it is our own Leather fork and
# the wallet's CI does not package one. CI builds it from source and stages the
# unpacked dist, and a local run does the same through CAT21_WALLET_LOCAL_DIST.
# Say so here rather than letting the download path 404 on a tag that has never
# existed.
if [ "$WALLET" = "cat21wallet" ] && [ -z "${CAT21_WALLET_LOCAL_DIST:-}" ]; then
  echo "cat21wallet is BUILT FROM SOURCE on purpose, not downloaded." >&2
  echo "" >&2
  echo "  It is our own wallet and still in development, so every e2e suite" >&2
  echo "  builds the latest sources. That is how a wallet regression shows up" >&2
  echo "  in the next run anywhere in the family instead of waiting for a" >&2
  echo "  release. There is no .crx to fetch and there is not meant to be one." >&2
  echo "" >&2
  echo "  In the cat21-wallet repo:   pnpm build:extension" >&2
  echo "  then point this at the result:" >&2
  echo "" >&2
  echo "    CAT21_WALLET_LOCAL_DIST=/path/to/cat21-wallet/apps/extension/dist \\" >&2
  echo "      bash $0 cat21wallet" >&2
  exit 2
fi

if [ "$WALLET" = "cat21wallet" ] && [ -n "${CAT21_WALLET_LOCAL_DIST:-}" ]; then
  # Source-built dist override. The cat21-wallet repo ships an
  # already-unpacked `apps/extension/dist/` after `pnpm build:extension`.
  # When CI builds the wallet alongside the SDK (or a dev wants to
  # iterate locally without publishing a CRX), point CAT21_WALLET_LOCAL_DIST
  # at that directory and we copy it straight in. Skips the CRX
  # download + unpack path entirely.
  if [ ! -f "${CAT21_WALLET_LOCAL_DIST}/manifest.json" ]; then
    echo "ERROR: CAT21_WALLET_LOCAL_DIST=${CAT21_WALLET_LOCAL_DIST} does not contain a manifest.json" >&2
    exit 1
  fi
  echo "Copying cat21-wallet dist from ${CAT21_WALLET_LOCAL_DIST}"
  fresh_extension_dir
  cp -R "${CAT21_WALLET_LOCAL_DIST}/." "$EXT_DIR/"
  EXT_VERSION="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).version" "$EXT_DIR/manifest.json")"
  echo "Staged cat21-wallet v${EXT_VERSION} to ${EXT_DIR}"
  exit 0
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

sha256_of() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }

if [ -f "$CRX_FILE" ] && [ "$(sha256_of "$CRX_FILE")" = "$ASSET_SHA256" ]; then
  echo "${ASSET_NAME} is already here."
else
  if [ -z "${GH_TOKEN:-}" ]; then
    echo "ERROR: GH_TOKEN env var required for gh release download" >&2
    exit 1
  fi
  echo "Downloading ${ASSET_NAME} from release ${RELEASE_TAG}..."
  gh release download "$RELEASE_TAG" \
    --repo "$REPO" \
    --pattern "$ASSET_NAME" \
    --output "$WORK_DIR/download.crx"
  ACTUAL_SHA256="$(sha256_of "$WORK_DIR/download.crx")"
  if [ "$ACTUAL_SHA256" != "$ASSET_SHA256" ]; then
    echo "ERROR: ${ASSET_NAME} has sha256 ${ACTUAL_SHA256}, this script pins ${ASSET_SHA256}" >&2
    exit 1
  fi
  mkdir -p "$CRX_DIR"
  mv "$WORK_DIR/download.crx" "$CRX_FILE"
fi

# unzip gets the signed archive alone, never the .crx: what stands in front of
# the archive is not covered by the signature.
node "$SCRIPT_DIR/signed-crx.mjs" "$CRX_FILE" "$EXTENSION_ID" "$WORK_DIR/archive.zip"
fresh_extension_dir
unzip -o -q "$WORK_DIR/archive.zip" -d "$EXT_DIR"

EXT_VERSION="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).version" "$EXT_DIR/manifest.json")"
if [ "$EXT_VERSION" != "$VERSION" ]; then
  echo "ERROR: manifest version ($EXT_VERSION) differs from pinned ($VERSION)" >&2
  rm -rf "$EXT_DIR"
  exit 1
fi
echo "Unpacked ${WALLET} v${EXT_VERSION} to ${EXT_DIR}"
