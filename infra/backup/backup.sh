#!/usr/bin/env bash
# Backup OMVI ERP ke repo restic off-site (dijalankan harian oleh systemd timer, atau manual):
#   sudo /opt/omvi/infra/backup/backup.sh
#
# Isi backup (satu snapshot restic, tag "omvi"):
#   <BACKUP_STAGING_DIR>/db/omvi.dump        pg_dump format custom (tanpa kompresi, supaya
#                                            restic bisa deduplikasi antar hari; restic sendiri
#                                            mengompresi)
#   <BACKUP_STAGING_DIR>/db/row-counts.tsv   jumlah baris tiap tabel, dari SNAPSHOT YANG SAMA
#                                            dengan dump (dipakai restore-test.sh)
#   <BACKUP_STAGING_DIR>/db/backup-info.txt  waktu, versi kode, ukuran, jumlah file storage
#   <OMVI_STORAGE_DIR>                       file upload (foto, lampiran)
# Lalu snapshot lama dibersihkan: harian/mingguan/bulanan sesuai KEEP_* (default 7/4/12).
#
# Konfigurasi & rahasia (password restic, kredensial remote) dari BACKUP_ENV_FILE
# (default /etc/omvi/backup.env, contoh: infra/backup/backup.env.example). Panduan: docs/deploy.md
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/lib.sh"
OMVI_LOG_TAG=omvi-backup

load_config
require_cmd docker restic flock
acquire_lock omvi-backup

KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
KEEP_MONTHLY="${KEEP_MONTHLY:-12}"
PING_URL="${BACKUP_PING_URL:-}"

# Gagal di titik mana pun (termasuk lewat die) -> lapor ke monitor. Sesi psql (coproc) ikut
# berakhir karena pipanya tertutup saat skrip keluar, sehingga transaksinya di-rollback.
on_exit() {
  local status=$1
  if ((status != 0)); then
    log "Backup GAGAL (exit $status)" >&2
    ping_monitor "$PING_URL" /fail
  fi
}
trap 'on_exit $?' EXIT
trap 'log "error di baris $LINENO" >&2' ERR

# Dump database + jumlah baris dari satu snapshot transaksi yang sama:
# sesi psql membuka transaksi REPEATABLE READ & mengekspor snapshot-nya, menghitung baris, lalu
# pg_dump memakai snapshot itu (--snapshot) selama sesi psql masih terbuka.
dump_database() {
  local dump_out=$1 counts_out=$2 snapshot="" counts=""
  # shellcheck disable=SC2016 # $POSTGRES_* sengaja diekspansi di dalam container
  local psql_cmd='exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
  # shellcheck disable=SC2016
  local dump_cmd='exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=0 --snapshot="$1"'

  coproc PSQL { omvi_compose exec -T postgres sh -c "$psql_cmd"; }
  # shellcheck disable=SC2153 # PSQL_PID dibuat otomatis oleh bash untuk coproc PSQL
  local psql_in=${PSQL[1]} psql_out=${PSQL[0]} psql_pid=$PSQL_PID

  printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;" "SELECT pg_export_snapshot();" >&"$psql_in"
  IFS= read -r -t 120 snapshot <&"$psql_out" || die "tidak bisa membuka transaksi snapshot di Postgres"
  [[ $snapshot =~ ^[0-9A-Fa-f-]+$ ]] || die "ID snapshot tidak valid dari Postgres"

  printf '%s\n' "$ROW_COUNT_SQL" >&"$psql_in"
  IFS= read -r -t 1800 counts <&"$psql_out" || die "gagal menghitung jumlah baris tabel"
  counts_to_tsv "$counts" >"$counts_out"

  log "pg_dump (snapshot $snapshot)..."
  omvi_compose exec -T postgres sh -c "$dump_cmd" sh "$snapshot" >"$dump_out"

  printf '%s\n' "COMMIT;" >&"$psql_in"
  exec {psql_in}>&-
  wait "$psql_pid" || die "sesi psql snapshot berakhir dengan error"
}

ping_monitor "$PING_URL" /start
check_restic_repo

db_dir="$BACKUP_STAGING_DIR/db"
mkdir -p "$db_dir"
started=$(date +%s)

log "Dump database..."
dump_database "$db_dir/omvi.dump.partial" "$db_dir/row-counts.tsv.partial"
# Validasi arsip: daftar isi harus bisa dibaca pg_restore
omvi_compose exec -T postgres pg_restore --list <"$db_dir/omvi.dump.partial" >/dev/null ||
  die "arsip pg_dump tidak valid"
mv -f "$db_dir/omvi.dump.partial" "$db_dir/omvi.dump"
mv -f "$db_dir/row-counts.tsv.partial" "$db_dir/row-counts.tsv"

paths=("$db_dir")
storage_files=0
if [[ -d $OMVI_STORAGE_DIR ]]; then
  storage_files=$(find "$OMVI_STORAGE_DIR" -type f | wc -l)
  paths+=("$OMVI_STORAGE_DIR")
else
  warn "folder storage tidak ada ($OMVI_STORAGE_DIR), hanya database yang dibackup"
fi

{
  printf 'created_at=%s\n' "$(date --iso-8601=seconds 2>/dev/null || date)"
  printf 'host=%s\n' "$BACKUP_HOST"
  printf 'git_commit=%s\n' "$(git -C "$OMVI_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  printf 'dump_bytes=%s\n' "$(wc -c <"$db_dir/omvi.dump" | tr -d ' ')"
  printf 'tables=%s\n' "$(wc -l <"$db_dir/row-counts.tsv" | tr -d ' ')"
  printf 'storage_dir=%s\n' "$OMVI_STORAGE_DIR"
  printf 'storage_files=%s\n' "$storage_files"
} >"$db_dir/backup-info.txt"

log "Upload ke restic (${#paths[@]} path, $storage_files file storage)..."
restic backup --no-scan --tag "$BACKUP_TAG" --host "$BACKUP_HOST" "${paths[@]}"

log "Retensi: harian $KEEP_DAILY, mingguan $KEEP_WEEKLY, bulanan $KEEP_MONTHLY"
restic forget --prune --tag "$BACKUP_TAG" --host "$BACKUP_HOST" \
  --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY"

log "Backup selesai dalam $(($(date +%s) - started)) detik"
ping_monitor "$PING_URL"
