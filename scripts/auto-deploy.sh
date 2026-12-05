#!/usr/bin/env bash
#
# Deploy otomatis — dijalankan timer systemd (cstyle-auto-deploy.timer) tiap
# ~15 menit, sebagai root.
#
# Alurnya pull-based, sama dengan setup TerraBot:
#
#   push ke main -> GitHub Actions: typecheck + uji + build
#                -> hijau: branch `release` dimajukan ke commit itu
#   server       -> timer ini: ada commit baru di `release`?
#                -> jalankan scripts/deploy.sh (tarik, pasang, bangun, uji,
#                   indeks, nyalakan ulang, cek /health)
#                -> gagal di langkah mana pun: KEMBALI ke commit sebelumnya,
#                   bangun ulang, nyalakan ulang, dan tandai commit itu supaya
#                   tidak dicoba lagi setiap 15 menit.
#
# Server tidak pernah menarik `main` langsung — hanya yang sudah lolos CI.
#
# Pemakaian manual (sama persis dengan yang dijalankan timer):
#   sudo ./scripts/auto-deploy.sh
#   sudo ./scripts/auto-deploy.sh --ulangi-yang-gagal   # coba lagi commit yang ditandai gagal

set -uo pipefail

AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AKAR"

BRANCH_RILIS="release"
LAYANAN_API="cstyle-api"
LAYANAN_WORKER="cstyle-worker"
PENGGUNA_LAYANAN="danielrudianto"
STATUS_DIR="/var/lib/cstyle-deploy"
BERKAS_GAGAL="$STATUS_DIR/failed-commit"
BERKAS_BAIK="$STATUS_DIR/last-good-commit"
KUNCI="/run/cstyle-auto-deploy.lock"

# Ruang kosong minimum sebelum mulai. npm ci + tsc butuh ruang sementara, dan
# disk penuh di tengah build meninggalkan node_modules setengah jadi.
MIN_DISK_MB=1500

# Konfigurasi operasi (URL healthchecks.io, kredensial B2) — di luar repo,
# milik root, mode 600. Boleh tidak ada: deploy tetap jalan tanpa notifikasi.
OPS_ENV="/etc/cstyle/ops.env"
HC_DEPLOY_URL=""
# shellcheck disable=SC1090
[[ -r "$OPS_ENV" ]] && source "$OPS_ENV"

log() { echo "[auto-deploy] $*"; }

lapor() {
  # $1 = "" (berhasil) atau "/fail". Kegagalan ping tidak boleh menggagalkan
  # deploy, jadi galatnya ditelan.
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

mkdir -p "$STATUS_DIR"

# Satu deploy dalam satu waktu. Deploy manual yang sedang jalan saat timer
# berbunyi akan membuat dua npm ci saling menimpa node_modules.
exec 9> "$KUNCI"
flock -n 9 || { log "deploy lain sedang berjalan — dilewati"; exit 0; }

git config --global --get-all safe.directory 2> /dev/null | grep -qx "$AKAR" ||
  git config --global --add safe.directory "$AKAR"

# ---------------------------------------------------------------------
# Prasyarat
# ---------------------------------------------------------------------
CABANG="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$CABANG" != "$BRANCH_RILIS" ]]; then
  log "server ada di branch '$CABANG', bukan '$BRANCH_RILIS' — lihat deploy/README.md bagian 'Deploy otomatis'"
  lapor /fail "server tidak di branch $BRANCH_RILIS"
  exit 1
fi

SISA_MB="$(df -Pm "$AKAR" | awk 'NR==2 {print $4}')"
if [[ "${SISA_MB:-0}" -lt $MIN_DISK_MB ]]; then
  log "ruang disk tinggal ${SISA_MB} MB (minimum ${MIN_DISK_MB} MB) — deploy dibatalkan"
  lapor /fail "disk tinggal ${SISA_MB} MB"
  exit 1
fi

if ! git fetch --quiet origin "$BRANCH_RILIS"; then
  log "git fetch gagal — dicoba lagi pada putaran berikutnya"
  exit 1
fi

SEKARANG="$(git rev-parse HEAD)"
TARGET="$(git rev-parse "origin/$BRANCH_RILIS")"

if [[ "$SEKARANG" == "$TARGET" ]]; then
  exit 0
fi

if [[ $ULANGI_GAGAL -eq 0 && -f "$BERKAS_GAGAL" && "$(cat "$BERKAS_GAGAL")" == "$TARGET" ]]; then
  # Diam: commit ini sudah pernah gagal dan sudah dilaporkan. Push perbaikan
  # baru ke main, atau jalankan dengan --ulangi-yang-gagal.
  exit 0
fi

log "versi baru: ${SEKARANG:0:7} -> ${TARGET:0:7}"
git --no-pager log --oneline "$SEKARANG..$TARGET" | sed 's/^/    /'

# ---------------------------------------------------------------------
# Deploy
# ---------------------------------------------------------------------
if CSTYLE_DEPLOY_LOCKED=1 "$AKAR/scripts/deploy.sh"; then
  echo "$TARGET" > "$BERKAS_BAIK"
  rm -f "$BERKAS_GAGAL"
  log "berhasil: ${TARGET:0:7} berjalan"
  lapor "" "deploy ${TARGET:0:7} berhasil"
  exit 0
fi

# ---------------------------------------------------------------------
# Kembali ke versi sebelumnya
# ---------------------------------------------------------------------
log "deploy ${TARGET:0:7} GAGAL — kembali ke ${SEKARANG:0:7}"
echo "$TARGET" > "$BERKAS_GAGAL"

# reset --hard TIDAK menghapus berkas yang tak dilacak git — gambar barang di
# upload/ dan .env aman. Jangan pernah ganti dengan `git clean`.
git reset --hard --quiet "$SEKARANG"

# node_modules hanya dipasang ulang bila daftar paketnya memang berbeda.
if ! git diff --quiet "$SEKARANG" "$TARGET" -- package-lock.json; then
  log "memasang ulang paket versi lama"
  npm ci --silent || { rm -rf node_modules && npm ci --silent; }
fi

KEMBALI_OK=1
npm run build > /dev/null || KEMBALI_OK=0
chown -R "$PENGGUNA_LAYANAN:$PENGGUNA_LAYANAN" "$AKAR"
systemctl restart "$LAYANAN_API" "$LAYANAN_WORKER"

PORTA="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '"\r')"
PORTA="${PORTA:-5000}"

# Versi lama mungkin belum punya /health (sebelum commit ini), jadi di sini
# cukup: proses menjawab HTTP dan tidak menyatakan dirinya sakit (503).
KODE=000
for _ in $(seq 1 15); do
  sleep 2
  KODE="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORTA}/health" 2> /dev/null || echo 000)"
  [[ "$KODE" != "000" && "$KODE" != "503" ]] && break
done

if [[ $KEMBALI_OK -eq 1 && "$KODE" != "000" && "$KODE" != "503" ]]; then
  log "sudah kembali ke ${SEKARANG:0:7} dan berjalan (HTTP $KODE)"
  lapor /fail "deploy ${TARGET:0:7} gagal; kembali ke ${SEKARANG:0:7}. Lihat: journalctl -u cstyle-auto-deploy"
  exit 1
fi

log "PERHATIAN: pengembalian ke ${SEKARANG:0:7} juga tidak sehat (HTTP $KODE) — perlu ditangani manual"
lapor /fail "DARURAT: deploy ${TARGET:0:7} gagal DAN pengembalian ke ${SEKARANG:0:7} tidak sehat"
exit 1
