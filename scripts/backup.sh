#!/usr/bin/env bash
#
# Backup harian Cstyle ke Backblaze B2 — dijalankan timer systemd
# (cstyle-backup.timer), sebagai root.
#
# Yang dicadangkan:
#   1. Database MongoDB "Cstyle"   -> mongodump --archive --gzip
#   2. Folder upload/ (gambar barang) -> tar.gz
#
# Keduanya diunggah ke B2 lewat rclone, lalu salinan lokal yang lebih tua dari
# BACKUP_LOCAL_DAYS hari dihapus. Retensi di B2 diatur dengan Lifecycle Rule
# bucket-nya (lihat deploy/README.md), bukan oleh skrip ini — supaya kunci B2
# di server cukup punya izin tulis, tanpa izin hapus. Server yang dibobol
# tidak bisa ikut menghapus backup-nya.
#
# healthchecks.io dipanggil di awal (/start), di akhir (sukses) dan saat gagal
# (/fail). Kalau backup TIDAK jalan sama sekali (timer mati, server mati),
# healthchecks.io sendiri yang mengirim peringatan karena ping-nya tidak datang.
#
# Pemakaian manual: sudo ./scripts/backup.sh

set -euo pipefail

AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OPS_ENV="/etc/cstyle/ops.env"

[[ $EUID -eq 0 ]] || { echo "harus dijalankan sebagai root (sudo)"; exit 1; }
[[ -r "$OPS_ENV" ]] || { echo "tidak ada $OPS_ENV — lihat deploy/README.md bagian 'Backup'"; exit 1; }

# shellcheck disable=SC1090
source "$OPS_ENV"

: "${B2_ACCOUNT_ID:?B2_ACCOUNT_ID belum diisi di $OPS_ENV}"
: "${B2_APPLICATION_KEY:?B2_APPLICATION_KEY belum diisi di $OPS_ENV}"
: "${B2_BUCKET:?B2_BUCKET belum diisi di $OPS_ENV}"
HC_BACKUP_URL="${HC_BACKUP_URL:-}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/cstyle}"
BACKUP_LOCAL_DAYS="${BACKUP_LOCAL_DAYS:-3}"
BASIS_DATA="Cstyle"

ping_hc() {
  [[ -n "$HC_BACKUP_URL" ]] || return 0
  curl -fsS -m 10 --retry 3 --data-raw "${2:-}" "${HC_BACKUP_URL}$1" > /dev/null 2>&1 || true
}

gagal() {
  echo "[backup] GAGAL: $*"
  ping_hc /fail "$*"
  exit 1
}
trap 'gagal "berhenti di baris $LINENO"' ERR

command -v mongodump > /dev/null || gagal "mongodump tidak ada (paket mongodb-database-tools)"
command -v rclone > /dev/null || gagal "rclone tidak ada (sudo apt install rclone)"

ping_hc /start

# Remote rclone dibentuk dari variabel lingkungan — tidak ada rclone.conf
# berisi kunci yang tergeletak di disk.
export RCLONE_CONFIG_B2_TYPE=b2
export RCLONE_CONFIG_B2_ACCOUNT="$B2_ACCOUNT_ID"
export RCLONE_CONFIG_B2_KEY="$B2_APPLICATION_KEY"
# Kunci aplikasi B2 yang dibatasi ke satu bucket tidak boleh memeriksa daftar
# bucket; tanpa ini rclone gagal dengan 401 sebelum mengunggah apa pun.
export RCLONE_B2_NO_CHECK_BUCKET=true

WAKTU="$(date -u +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/cstyle-db-$WAKTU.archive.gz"
UP_FILE="$BACKUP_DIR/cstyle-upload-$WAKTU.tar.gz"

echo "[backup] mongodump $BASIS_DATA"
mongodump --quiet --db "$BASIS_DATA" --archive="$DB_FILE" --gzip

# Arsip kosong berarti dump-nya tidak menghasilkan apa-apa — lebih baik gagal
# keras daripada mengunggah file kosong dan mengira sudah aman.
[[ $(stat -c %s "$DB_FILE") -gt 1024 ]] || gagal "hasil mongodump terlalu kecil ($(stat -c %s "$DB_FILE") byte)"

if [[ -d "$AKAR/upload" ]]; then
  echo "[backup] arsip upload/"
  tar -czf "$UP_FILE" -C "$AKAR" upload
fi

echo "[backup] unggah ke b2:$B2_BUCKET"
TUJUAN="b2:$B2_BUCKET/$(date -u +%Y/%m)"
rclone copy --quiet "$DB_FILE" "$TUJUAN/"
[[ -f "$UP_FILE" ]] && rclone copy --quiet "$UP_FILE" "$TUJUAN/"

# Pastikan benar-benar sampai: ukurannya di B2 harus sama dengan lokal.
UKURAN_B2="$(rclone size --json "$TUJUAN/$(basename "$DB_FILE")" | grep -oE '"bytes":[0-9]+' | cut -d: -f2)"
[[ "$UKURAN_B2" == "$(stat -c %s "$DB_FILE")" ]] || gagal "ukuran di B2 ($UKURAN_B2) tidak sama dengan lokal"

find "$BACKUP_DIR" -name 'cstyle-*' -type f -mtime +"$BACKUP_LOCAL_DAYS" -delete

UKURAN="$(du -h "$DB_FILE" | cut -f1)"
echo "[backup] selesai: $(basename "$DB_FILE") ($UKURAN)"
ping_hc "" "db $UKURAN -> $TUJUAN"
