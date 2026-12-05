#!/usr/bin/env bash
#
# Deploy otomatis versi Docker — pengganti scripts/auto-deploy.sh setelah
# pindah ke Docker (lihat deploy/README.md bagian "Pindah ke Docker").
# Dijalankan timer systemd tiap ~3 menit, sebagai root.
#
# Alurnya sama dengan versi systemd, bedanya server TIDAK membangun apa pun:
#
#   push ke main -> GitHub Actions: uji + build image -> GHCR (tag = SHA)
#                -> branch `release` dimajukan
#   server       -> ada commit baru di `release`?
#                -> docker pull image:SHA itu
#                -> git maju ke commit itu (compose & skrip ikut terbaru)
#                -> indeks MongoDB diselaraskan
#                -> docker compose up -d   (api + worker)
#                -> /health harus 200 dalam 60 detik
#                -> gagal: kembali ke image SEBELUMNYA — tanpa build, beberapa
#                   detik — dan commit itu ditandai supaya tidak dicoba lagi.
#
# Pemakaian manual:
#   sudo ./scripts/auto-deploy-docker.sh
#   sudo ./scripts/auto-deploy-docker.sh --ulangi-yang-gagal

set -uo pipefail

AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AKAR"

IMAGE="ghcr.io/danielrudianto/cstyle-node-2.0"
BRANCH_RILIS="release"
PENGGUNA_LAYANAN="danielrudianto"
BASIS_DATA="Cstyle"
STATUS_DIR="/var/lib/cstyle-deploy"
BERKAS_GAGAL="$STATUS_DIR/failed-commit"
BERKAS_BAIK="$STATUS_DIR/last-good-commit"
BERKAS_TAG="$STATUS_DIR/current-tag"
KUNCI="/run/cstyle-auto-deploy.lock"
MIN_DISK_MB=1500
SIMPAN_IMAGE=3

OPS_ENV="/etc/cstyle/ops.env"
HC_DEPLOY_URL=""
# shellcheck disable=SC1090
[[ -r "$OPS_ENV" ]] && source "$OPS_ENV"

log() { echo "[auto-deploy] $*"; }
lapor() {
  [[ -n "${HC_DEPLOY_URL:-}" ]] || return 0
  curl -fsS -m 10 --retry 3 --data-raw "${2:-}" "${HC_DEPLOY_URL}$1" > /dev/null 2>&1 || true
}

ULANGI_GAGAL=0
for arg in "$@"; do
  case "$arg" in
    --ulangi-yang-gagal) ULANGI_GAGAL=1 ;;
    *) log "pilihan tidak dikenal: $arg"; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { log "harus dijalankan sebagai root (sudo)"; exit 1; }
command -v docker > /dev/null || { log "docker belum terpasang"; exit 1; }

mkdir -p "$STATUS_DIR"
exec 9> "$KUNCI"
flock -n 9 || { log "deploy lain sedang berjalan — dilewati"; exit 0; }

git config --global --get-all safe.directory 2> /dev/null | grep -qx "$AKAR" ||
  git config --global --add safe.directory "$AKAR"

# Pemilik upload/ di host = pengguna di dalam container, supaya gambar barang
# yang diunggah bisa ditulis dan tetap milik danielrudianto.
export APP_UID APP_GID
APP_UID="$(id -u "$PENGGUNA_LAYANAN")"
APP_GID="$(id -g "$PENGGUNA_LAYANAN")"

compose() { docker compose -f "$AKAR/docker-compose.yml" --project-directory "$AKAR" "$@"; }

sehat() {
  # $1 = jumlah percobaan @2 detik. Benar-benar 200: mongo, redis, worker ok.
  local kode=000
  for _ in $(seq 1 "$1"); do
    sleep 2
    kode="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORTA}/health" 2> /dev/null || echo 000)"
    [[ "$kode" == "200" ]] && return 0
  done
  log "/health terakhir: HTTP $kode"
  return 1
}

PORTA="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '"\r')"
PORTA="${PORTA:-5000}"

# ---------------------------------------------------------------- prasyarat
CABANG="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$CABANG" != "$BRANCH_RILIS" ]]; then
  log "server ada di branch '$CABANG', bukan '$BRANCH_RILIS'"
  lapor /fail "server tidak di branch $BRANCH_RILIS"
  exit 1
fi

SISA_MB="$(df -Pm /var/lib/docker 2> /dev/null | awk 'NR==2 {print $4}')"
if [[ "${SISA_MB:-0}" -lt $MIN_DISK_MB ]]; then
  log "ruang disk tinggal ${SISA_MB} MB (minimum ${MIN_DISK_MB} MB) — dibatalkan"
  lapor /fail "disk tinggal ${SISA_MB} MB"
  exit 1
fi

git fetch --quiet origin "$BRANCH_RILIS" || { log "git fetch gagal — dicoba lagi nanti"; exit 1; }

SEKARANG="$(git rev-parse HEAD)"
TARGET="$(git rev-parse "origin/$BRANCH_RILIS")"
TAG_SEKARANG="$(cat "$BERKAS_TAG" 2> /dev/null || true)"

# Sudah di versi terbaru dan container-nya memang versi itu: tidak ada kerja.
if [[ "$SEKARANG" == "$TARGET" && "$TAG_SEKARANG" == "$TARGET" ]]; then
  exit 0
fi

if [[ $ULANGI_GAGAL -eq 0 && -f "$BERKAS_GAGAL" && "$(cat "$BERKAS_GAGAL")" == "$TARGET" ]]; then
  exit 0
fi

log "versi baru: ${TAG_SEKARANG:0:7} -> ${TARGET:0:7}"

# ------------------------------------------------------------------- tarik
# Kegagalan menarik (jaringan, image belum selesai dibangun) BUKAN kegagalan
# versi: tidak ditandai, dicoba lagi pada putaran berikutnya.
if ! docker pull --quiet "$IMAGE:$TARGET" > /dev/null; then
  log "docker pull $IMAGE:${TARGET:0:7} gagal — dicoba lagi nanti"
  exit 1
fi

git merge --ff-only --quiet "origin/$BRANCH_RILIS" || {
  log "git tidak bisa maju lurus ke release — periksa perubahan lokal"
  lapor /fail "git merge --ff-only gagal"
  exit 1
}

# Indeks MongoDB: createIndex() tidak melakukan apa-apa bila sudah ada.
if command -v mongosh > /dev/null; then
  mongosh "$BASIS_DATA" --quiet --file scripts/create-indexes.js > /dev/null ||
    log "PERINGATAN: penyelarasan indeks gagal (deploy tetap lanjut)"
fi

chown -R "$PENGGUNA_LAYANAN:$PENGGUNA_LAYANAN" "$AKAR"

# ------------------------------------------------------------------ nyalakan
if CSTYLE_TAG="$TARGET" compose up -d --remove-orphans && sehat 30; then
  echo "$TARGET" > "$BERKAS_TAG"
  echo "$TARGET" > "$BERKAS_BAIK"
  rm -f "$BERKAS_GAGAL"
  log "berhasil: ${TARGET:0:7} berjalan"
  lapor "" "deploy ${TARGET:0:7} berhasil"

  # Simpan beberapa image terakhir untuk rollback cepat; sisanya dibuang.
  docker image ls "$IMAGE" --format '{{.CreatedAt}}\t{{.ID}}\t{{.Tag}}' |
    sort -r | awk -F'\t' -v keep="$SIMPAN_IMAGE" -v cur="$TARGET" \
      'NR>keep && $3!=cur {print $2}' |
    xargs -r docker image rm -f > /dev/null 2>&1 || true
  docker image prune -f > /dev/null 2>&1 || true
  exit 0
fi

# ----------------------------------------------------------------- kembali
log "deploy ${TARGET:0:7} GAGAL"
echo "$TARGET" > "$BERKAS_GAGAL"
CSTYLE_TAG="$TARGET" compose logs --tail 30 api worker 2> /dev/null | tail -60

git reset --hard --quiet "$SEKARANG"

if [[ -z "$TAG_SEKARANG" ]]; then
  log "DARURAT: tidak ada image sebelumnya untuk kembali — tangani manual"
  lapor /fail "DARURAT: deploy ${TARGET:0:7} gagal, tidak ada image sebelumnya"
  exit 1
fi

log "kembali ke image ${TAG_SEKARANG:0:7}"
if CSTYLE_TAG="$TAG_SEKARANG" compose up -d --remove-orphans && sehat 30; then
  log "sudah kembali ke ${TAG_SEKARANG:0:7} dan sehat"
  lapor /fail "deploy ${TARGET:0:7} gagal; kembali ke ${TAG_SEKARANG:0:7}"
  exit 1
fi

log "DARURAT: pengembalian ke ${TAG_SEKARANG:0:7} juga tidak sehat — tangani manual"
lapor /fail "DARURAT: deploy ${TARGET:0:7} gagal DAN pengembalian ke ${TAG_SEKARANG:0:7} tidak sehat"
exit 1
