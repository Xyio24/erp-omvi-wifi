#!/usr/bin/env bash
# Backup OMVI ERP ke repo restic (dijalankan tiap malam 02:00 WIB oleh systemd timer, atau manual):
#   sudo /opt/omvi/infra/backup/backup.sh
#
# Tujuan utama: NAS kantor (milik owner, mencerminkan semuanya): repo restic di folder NFS/SMB yang
# di-mount (BACKUP_REQUIRE_MOUNT memastikan mount ada) atau lewat SFTP ke NAS. Bisa juga off-site
# (rclone/S3). Panduan: docs/deploy.md bagian 9.
#
# Isi backup (satu snapshot restic, tag "omvi"):
#   <BACKUP_STAGING_DIR>/db/omvi.dump        pg_dump format custom (tanpa kompresi, supaya
#                                            restic bisa deduplikasi antar hari; restic sendiri
#                                            mengompresi)
#   <BACKUP_STAGING_DIR>/db/row-counts.tsv   jumlah baris tiap tabel, dari SNAPSHOT YANG SAMA
#                                            dengan dump (dipakai restore-test.sh)
#   <BACKUP_STAGING_DIR>/db/checks.tsv       jumlah migrasi Drizzle + checksum isi tabel bisnis terpilih
#                                            (BACKUP_CHECKSUM_TABLES), juga dari snapshot yang sama
#   <BACKUP_STAGING_DIR>/db/storage-manifest.tsv  path, ukuran & sha256 tiap file storage (BACKUP_STORAGE_HASH=0
#                                            mematikan sha256 bila storage sangat besar)
#   <BACKUP_STAGING_DIR>/db/backup-info.txt  waktu, versi kode, ukuran, jumlah file storage
#   <OMVI_STORAGE_DIR>                       file upload (foto, lampiran) di disk lokal server
#   <OMVI_ENV_FILE>                          .env.production (berisi OMVI_ENCRYPTION_KEY: tanpanya
#                                            password PPPoE/perangkat di dump tidak bisa dibaca)
# Lalu snapshot lama dibersihkan: harian/mingguan/bulanan sesuai KEEP_* (default 7/4/12).
# Hasilnya ditulis ke <HOST_STATUS_DIR>/backup-status.json (dibaca aplikasi, menu Status Server).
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

STATUS_FILE=backup-status.json
LAST_SUCCESS=$(status_value "$HOST_STATUS_DIR/$STATUS_FILE" last_success_at)
STARTED_AT=$(date --iso-8601=seconds 2>/dev/null || date)

KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
KEEP_MONTHLY="${KEEP_MONTHLY:-12}"
PING_URL="${BACKUP_PING_URL:-}"
CHECKSUM_TABLES="${BACKUP_CHECKSUM_TABLES:-$CHECKSUM_TABLES_DEFAULT}"
STORAGE_HASH="${BACKUP_STORAGE_HASH:-1}"

# Gagal di titik mana pun (termasuk lewat die) -> lapor ke monitor. Sesi psql (coproc) ikut
# berakhir karena pipanya tertutup saat skrip keluar, sehingga transaksinya di-rollback.
on_exit() {
  local status=$1
  if ((status != 0)); then
    log "Backup GAGAL (exit $status)" >&2
    write_status_json "$STATUS_FILE" s:state=failed "s:started_at=$STARTED_AT" "s:last_success_at=$LAST_SUCCESS" \
      "s:error=${OMVI_LAST_ERROR:-error tak terduga (exit $status), lihat journalctl -u omvi-backup}"
    ping_monitor "$PING_URL" /fail
  fi
}
trap 'on_exit $?' EXIT
trap 'log "error di baris $LINENO" >&2' ERR

# Dump database + jumlah baris dari satu snapshot transaksi yang sama:
# sesi psql membuka transaksi REPEATABLE READ & mengekspor snapshot-nya, menghitung baris, lalu
# pg_dump memakai snapshot itu (--snapshot) selama sesi psql masih terbuka. Jumlah migrasi & checksum tabel
# terpilih dihitung di snapshot yang sama (restore-test.sh membandingkannya dengan hasil restore).
dump_database() {
  local dump_out=$1 counts_out=$2 checks_out=$3 snapshot="" counts="" migrations="" checksums=""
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

  printf '%s\n' "$MIGRATION_COUNT_SQL" >&"$psql_in"
  IFS= read -r -t 300 migrations <&"$psql_out" || die "gagal membaca jumlah migrasi"
  [[ $migrations =~ ^[0-9]+$ ]] || die "jumlah migrasi tidak valid dari Postgres"
  checksum_sql "$CHECKSUM_TABLES" >&"$psql_in"
  printf '\n' >&"$psql_in"
  IFS= read -r -t 1800 checksums <&"$psql_out" || die "gagal menghitung checksum tabel"
  {
    printf 'migrations\t%s\n' "$migrations"
    counts_to_tsv "$checksums" | sed 's/^/checksum:/'
  } >"$checks_out"

  log "pg_dump (snapshot $snapshot)..."
  omvi_compose exec -T postgres sh -c "$dump_cmd" sh "$snapshot" >"$dump_out"

  printf '%s\n' "COMMIT;" >&"$psql_in"
  exec {psql_in}>&-
  wait "$psql_pid" || die "sesi psql snapshot berakhir dengan error"
}

ping_monitor "$PING_URL" /start
write_status_json "$STATUS_FILE" s:state=running "s:started_at=$STARTED_AT" "s:last_success_at=$LAST_SUCCESS"
# NAS harus ter-mount: kalau tidak, restic menulis ke folder kosong di disk lokal
require_mount "$BACKUP_REQUIRE_MOUNT"
check_restic_repo

db_dir="$BACKUP_STAGING_DIR/db"
mkdir -p "$db_dir"
started=$(date +%s)

log "Dump database..."
dump_database "$db_dir/omvi.dump.partial" "$db_dir/row-counts.tsv.partial" "$db_dir/checks.tsv.partial"
# Validasi arsip: daftar isi harus bisa dibaca pg_restore
omvi_compose exec -T postgres pg_restore --list <"$db_dir/omvi.dump.partial" >/dev/null ||
  die "arsip pg_dump tidak valid"
mv -f "$db_dir/omvi.dump.partial" "$db_dir/omvi.dump"
mv -f "$db_dir/row-counts.tsv.partial" "$db_dir/row-counts.tsv"
mv -f "$db_dir/checks.tsv.partial" "$db_dir/checks.tsv"

paths=("$db_dir")
storage_files=0
if [[ -d $OMVI_STORAGE_DIR ]]; then
  log "Manifest storage (sha256=$STORAGE_HASH)..."
  storage_manifest "$OMVI_STORAGE_DIR" "$STORAGE_HASH" >"$db_dir/storage-manifest.tsv.partial"
  mv -f "$db_dir/storage-manifest.tsv.partial" "$db_dir/storage-manifest.tsv"
  storage_files=$(wc -l <"$db_dir/storage-manifest.tsv" | tr -d ' ')
  paths+=("$OMVI_STORAGE_DIR")
else
  : >"$db_dir/storage-manifest.tsv"
  warn "folder storage tidak ada ($OMVI_STORAGE_DIR), hanya database yang dibackup"
fi

# .env.production ikut dibackup (kunci enkripsi ada di sana); NAS dikelola owner & mencerminkan semuanya
env_included=0
if [[ -r $OMVI_ENV_FILE ]]; then
  paths+=("$OMVI_ENV_FILE")
  env_included=1
else
  warn "env produksi tidak bisa dibaca ($OMVI_ENV_FILE), TIDAK ikut dibackup"
fi

{
  printf 'created_at=%s\n' "$(date --iso-8601=seconds 2>/dev/null || date)"
  printf 'host=%s\n' "$BACKUP_HOST"
  printf 'git_commit=%s\n' "$(git -C "$OMVI_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  printf 'dump_bytes=%s\n' "$(wc -c <"$db_dir/omvi.dump" | tr -d ' ')"
  printf 'tables=%s\n' "$(wc -l <"$db_dir/row-counts.tsv" | tr -d ' ')"
  printf 'migrations=%s\n' "$(grep -E '^migrations'$'\t' "$db_dir/checks.tsv" | cut -f2)"
  printf 'storage_hash=%s\n' "$STORAGE_HASH"
  printf 'storage_dir=%s\n' "$OMVI_STORAGE_DIR"
  printf 'storage_files=%s\n' "$storage_files"
  printf 'env_file=%s\n' "$([[ $env_included == 1 ]] && echo "$OMVI_ENV_FILE" || echo none)"
} >"$db_dir/backup-info.txt"

log "Upload ke restic (${#paths[@]} path, $storage_files file storage)..."
restic backup --no-scan --exclude-caches --tag "$BACKUP_TAG" --host "$BACKUP_HOST" "${paths[@]}"
snapshot_id=$(restic snapshots --json --latest 1 --tag "$BACKUP_TAG" --host "$BACKUP_HOST" |
  grep -o '"short_id":"[0-9a-f]*"' | head -n 1 | cut -d'"' -f4) || true

log "Retensi: harian $KEEP_DAILY, mingguan $KEEP_WEEKLY, bulanan $KEEP_MONTHLY"
restic forget --prune --tag "$BACKUP_TAG" --host "$BACKUP_HOST" \
  --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY"

duration=$(($(date +%s) - started))
log "Backup selesai dalam $duration detik"
write_status_json "$STATUS_FILE" s:state=ok "s:started_at=$STARTED_AT" "s:finished_at=$(date --iso-8601=seconds 2>/dev/null || date)" \
  "s:last_success_at=$(date --iso-8601=seconds 2>/dev/null || date)" "s:snapshot_id=${snapshot_id:-}" \
  "n:duration_sec=$duration" "n:dump_bytes=$(wc -c <"$db_dir/omvi.dump" | tr -d ' ')" "n:tables=$(wc -l <"$db_dir/row-counts.tsv" | tr -d ' ')" \
  "n:storage_files=$storage_files" "n:env_included=$env_included" \
  "s:keep=$KEEP_DAILY harian / $KEEP_WEEKLY mingguan / $KEEP_MONTHLY bulanan"
ping_monitor "$PING_URL"
