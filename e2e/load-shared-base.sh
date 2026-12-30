#!/usr/bin/env bash
# Loads the Debian image that the stack's images share into the current buildx
# builder. Run it before `docker compose build`.
#
# Several images of the stack start from this one. Built at the same time, they
# share one download of its layer, and BuildKit can lose that layer when the
# build that began the download is cancelled: "failed commit on ref
# layer-sha256:... no such file or directory" (moby/buildkit#7471). With the
# layer in the builder there is no download left to share.
#
# Needs a docker-container builder (docker/setup-buildx-action), like the gha
# cache does.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

base="$(sed -nE 's/^ *FROM (debian:[^ ]+).*$/\1/p' docker-compose.regtest.yml docker-compose.consumer-environment.yml | sort -u)"
if [[ ! "$base" =~ ^debian:[a-z0-9.-]+@sha256:[0-9a-f]{64}$ ]]; then
  echo "load-shared-base: expected one Debian image pinned by digest in the compose files, found: ${base:-none}" >&2
  exit 1
fi

# The layer is unpacked only for a step that runs on it.
printf 'FROM %s\nRUN true\n' "$base" | docker buildx build --output type=cacheonly -
