#!/usr/bin/env bash
#
# `docker compose` untuk Cstyle, dengan tag image yang SEDANG berjalan.
#
# docker-compose.yml butuh CSTYLE_TAG, dan nilainya hanya diketahui
# auto-deploy (disimpan di /var/lib/cstyle-deploy/current-tag). Tanpa
# pembungkus ini, `docker compose ps` / `logs` / `restart` manual gagal atau —
# lebih buruk — menyalakan versi lain.
#
# Contoh:
#   sudo ./scripts/dc.sh ps
#   sudo ./scripts/dc.sh logs -f --tail 100 api
#   sudo ./scripts/dc.sh restart worker
#   sudo ./scripts/dc.sh run --rm api node dist/tools/replay-fifo.js --db Cstyle --penuh

set -euo pipefail
AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAG_FILE="/var/lib/cstyle-deploy/current-tag"

[[ -r "$TAG_FILE" ]] || { echo "belum ada $TAG_FILE — Docker belum pernah di-deploy"; exit 1; }

export CSTYLE_TAG APP_UID APP_GID
CSTYLE_TAG="$(cat "$TAG_FILE")"
APP_UID="$(id -u danielrudianto)"
APP_GID="$(id -g danielrudianto)"

exec docker compose -f "$AKAR/docker-compose.yml" --project-directory "$AKAR" "$@"
