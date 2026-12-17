#!/usr/bin/env bash
# Uji restore backup OMVI ERP (mingguan lewat systemd timer, atau manual):
#   sudo /opt/omvi/infra/backup/restore-test.sh
#
# Langkah:
#   1. restic check (struktur repo) lalu ambil snapshot terbaru bertag "omvi" dari host ini
#   2. restore dump database ke container Postgres SEMENTARA (tanpa jaringan, dihapus di akhir);
#      database produksi tidak disentuh sama sekali
#   3. bandingkan jumlah baris tiap tabel dengan row-counts.tsv yang dicatat saat backup
#      (snapshot transaksi yang sama dengan dump, jadi harus persis sama)
#   4. tabel wajib (RESTORE_TEST_REQUIRED_TABLES, default "user staff settings") tidak boleh kosong
#   5. jumlah migrasi Drizzle dan checksum isi tabel bisnis terpilih (checks.tsv) dicocokkan dengan hasil restore
#      (snapshot lama tanpa checks.tsv = peringatan saja)
#   6. jumlah file storage di snapshot dicocokkan dengan catatan backup (beda = peringatan saja,
#      karena upload bisa terjadi saat backup berjalan), lalu RESTORE_TEST_STORAGE_SAMPLE (default 5) file acak
#      dari manifest direstore dan dicocokkan ukuran + sha256-nya (beda = GAGAL)
#   7. .env.production ada di snapshot (tidak ada = peringatan saja: snapshot lama belum memuatnya)
# Latihan bulanan & cara membaca hasilnya: docs/backup-restore.md.
# Hasil ditulis ke <HOST_STATUS_DIR>/restore-test-status.json (dibaca aplikasi).
# Exit 0 = backup bisa direstore & lengkap. Konfigurasi sama dengan backup.sh.
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/lib.sh"
OMVI_LOG_TAG=omvi-restore-test

load_config
require_cmd docker restic flock od shuf sha256sum
acquire_lock omvi-restore-test

STATUS_FILE=restore-test-status.json
LAST_SUCCESS=$(status_value "$HOST_STATUS_DIR/$STATUS_FILE" last_success_at)
STARTED_AT=$(date --iso-8601=seconds 2>/dev/null || date)

PING_URL="${RESTORE_TEST_PING_URL:-}"
REQUIRED_TABLES="${RESTORE_TEST_REQUIRED_TABLES:-user staff settings}"
READY_TIMEOUT="${RESTORE_TEST_READY_TIMEOUT:-300}"
STORAGE_SAMPLE="${RESTORE_TEST_STORAGE_SAMPLE:-5}"
CHECKSUM_TABLES="${BACKUP_CHECKSUM_TABLES:-$CHECKSUM_TABLES_DEFAULT}"
[[ $STORAGE_SAMPLE =~ ^[0-9]+$ ]] || die "RESTORE_TEST_STORAGE_SAMPLE harus angka"
PG_IMAGE="${RESTORE_TEST_IMAGE:-$(env_value "$OMVI_ENV_FILE" POSTGRES_IMAGE)}"
PG_IMAGE="${PG_IMAGE:-timescale/timescaledb-ha:pg18}"
# Superuser container uji = user produksi: katalog TimescaleDB (bgw_job.owner) mereferensikan role ini
PG_USER="$(env_value "$OMVI_ENV_FILE" POSTGRES_USER)"
PG_USER="${PG_USER:-omvi}"
[[ $PG_USER =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "POSTGRES_USER tidak valid untuk uji restore"

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/omvi-restore-test.XXXXXX")"
container="omvi-restore-test-$$"

on_exit() {
  local status=$1
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$work_dir"
  if ((status != 0)); then
    log "Uji restore GAGAL (exit $status)" >&2
    write_status_json "$STATUS_FILE" s:state=failed "s:started_at=$STARTED_AT" "s:last_success_at=$LAST_SUCCESS" \
      "s:error=${OMVI_LAST_ERROR:-error tak terduga (exit $status), lihat journalctl -u omvi-restore-test}"
    ping_monitor "$PING_URL" /fail
  fi
}
trap 'on_exit $?' EXIT
trap 'log "error di baris $LINENO" >&2' ERR

# psql di container uji sebagai superuser lokal; argumen tambahan diteruskan apa adanya
pg() { docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }

ping_monitor "$PING_URL" /start
write_status_json "$STATUS_FILE" s:state=running "s:started_at=$STARTED_AT" "s:last_success_at=$LAST_SUCCESS"
require_mount "$BACKUP_REQUIRE_MOUNT"
check_restic_repo

log "Cek struktur repo restic..."
restic check >/dev/null

# Kunci ke satu snapshot (ID), supaya semua file diambil dari snapshot yang sama
snapshot=$(restic snapshots --json --latest 1 --tag "$BACKUP_TAG" --host "$BACKUP_HOST" |
  grep -o '"id":"[0-9a-f]\{64\}"' | head -n 1 | cut -d'"' -f4) || true
[[ -n $snapshot ]] || die "belum ada snapshot bertag '$BACKUP_TAG' dari host '$BACKUP_HOST'"
log "Snapshot terbaru: ${snapshot:0:8}"

dump_path=$(restic ls "$snapshot" | grep -E '/db/omvi\.dump$' | head -n 1) || true
[[ -n $dump_path ]] || die "snapshot ${snapshot:0:8} tidak berisi db/omvi.dump"
db_dir=${dump_path%/omvi.dump}

restic dump "$snapshot" "$dump_path" >"$work_dir/omvi.dump"
restic dump "$snapshot" "$db_dir/row-counts.tsv" >"$work_dir/row-counts.tsv"
restic dump "$snapshot" "$db_dir/backup-info.txt" >"$work_dir/backup-info.txt" || : >"$work_dir/backup-info.txt"
# Berkas verifikasi tambahan (snapshot lama belum memilikinya)
restic dump "$snapshot" "$db_dir/checks.tsv" >"$work_dir/checks.tsv" 2>/dev/null || : >"$work_dir/checks.tsv"
restic dump "$snapshot" "$db_dir/storage-manifest.tsv" >"$work_dir/storage-manifest.tsv" 2>/dev/null || : >"$work_dir/storage-manifest.tsv"
log "Dump: $(wc -c <"$work_dir/omvi.dump" | tr -d ' ') byte, $(wc -l <"$work_dir/row-counts.tsv" | tr -d ' ') tabel tercatat"

log "Menyalakan Postgres sementara ($PG_IMAGE)..."
password=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
docker run -d --name "$container" --network none --label omvi.restore-test=true \
  --memory "${RESTORE_TEST_MEM_LIMIT:-1g}" --shm-size 512m -e POSTGRES_USER="$PG_USER" -e POSTGRES_DB=postgres -e POSTGRES_PASSWORD="$password" \
  "$PG_IMAGE" >/dev/null

# Lewat TCP: server sementara saat inisialisasi hanya mendengar di socket. Harus siap 3x berturut-turut.
ready=0
for ((i = 0; i < READY_TIMEOUT; i += 2)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U "$PG_USER" -d postgres >/dev/null 2>&1; then
    ready=$((ready + 1))
    ((ready >= 3)) && break
  else
    ready=0
  fi
  sleep 2
done
((ready >= 3)) || die "Postgres sementara tidak siap dalam $READY_TIMEOUT detik"

log "Restore dump..."
docker exec -i "$container" sh -c 'cat >/tmp/omvi.dump' <"$work_dir/omvi.dump"
pg -d postgres -c "CREATE DATABASE restore_test"
# TimescaleDB: restore harus diapit pre_restore/post_restore
pg -d restore_test -c "CREATE EXTENSION IF NOT EXISTS timescaledb" -c "SELECT timescaledb_pre_restore()" >/dev/null
docker exec "$container" pg_restore -U "$PG_USER" -d restore_test --no-owner --no-acl --exit-on-error /tmp/omvi.dump
pg -d restore_test -c "SELECT timescaledb_post_restore()" >/dev/null

log "Membandingkan jumlah baris..."
restored_tsv="$work_dir/restored.tsv"
counts_to_tsv "$(pg -d restore_test -c "$ROW_COUNT_SQL")" >"$restored_tsv"

failures=0
declare -A restored=()
while IFS=$'\t' read -r table n; do
  [[ -n $table ]] && restored[$table]=$n
done <"$restored_tsv"

printf '%-32s %12s %12s  %s\n' "TABEL" "BACKUP" "RESTORE" "STATUS"
while IFS=$'\t' read -r table expected; do
  [[ -n $table ]] || continue
  actual=${restored[$table]:-HILANG}
  status=OK
  if [[ $actual != "$expected" ]]; then
    status=BEDA
    failures=$((failures + 1))
  fi
  printf '%-32s %12s %12s  %s\n' "$table" "$expected" "$actual" "$status"
done <"$work_dir/row-counts.tsv"

read -r -a required <<<"$REQUIRED_TABLES"
for table in "${required[@]}"; do
  if [[ ${restored[$table]:-0} -lt 1 ]]; then
    warn "tabel wajib '$table' kosong / tidak ada di hasil restore"
    failures=$((failures + 1))
  fi
done

if [[ -s $work_dir/checks.tsv ]]; then
  log "Membandingkan jumlah migrasi & checksum tabel..."
  {
    printf 'migrations\t%s\n' "$(pg -d restore_test -c "$MIGRATION_COUNT_SQL")"
    counts_to_tsv "$(pg -d restore_test -c "$(checksum_sql "$CHECKSUM_TABLES")")" | sed 's/^/checksum:/'
  } >"$work_dir/restored-checks.tsv"
  compare_tsv "PEMERIKSAAN" "$work_dir/checks.tsv" "$work_dir/restored-checks.tsv"
  failures=$((failures + COMPARE_FAILURES))
else
  warn "snapshot ini tidak memuat checks.tsv (dibuat sebelum fitur ini): jumlah migrasi & checksum tabel tidak diperiksa"
fi

expected_files=$(grep -E '^storage_files=' "$work_dir/backup-info.txt" | cut -d= -f2) || true
storage_dir=$(grep -E '^storage_dir=' "$work_dir/backup-info.txt" | cut -d= -f2-) || true
if [[ -n $storage_dir && -n $expected_files && $expected_files -gt 0 ]]; then
  snapshot_files=$(restic ls --long --recursive "$snapshot" "$storage_dir" | grep -c '^-') || true
  if [[ $snapshot_files != "$expected_files" ]]; then
    warn "file storage di snapshot: $snapshot_files, tercatat saat backup: $expected_files"
  else
    log "File storage: $snapshot_files (cocok)"
  fi
  # Restore sampel file acak dari manifest lalu cocokkan ukuran & sha256 (bukti isi file utuh, bukan sekadar ada)
  if [[ -s $work_dir/storage-manifest.tsv && $STORAGE_SAMPLE -gt 0 ]]; then
    shuf -n "$STORAGE_SAMPLE" "$work_dir/storage-manifest.tsv" >"$work_dir/sample-manifest.tsv"
    while IFS=$'\t' read -r rel _; do
      restic restore "$snapshot" --target "$work_dir/files" --include "$storage_dir/$rel" >/dev/null
    done <"$work_dir/sample-manifest.tsv"
    verify_storage_dir "$work_dir/sample-manifest.tsv" "$work_dir/files$storage_dir" subset
    if ((STORAGE_FAILURES > 0)); then
      failures=$((failures + STORAGE_FAILURES))
    else
      log "Sampel file storage: $STORAGE_CHECKED file cocok dengan manifest"
    fi
  fi
fi

env_file=$(grep -E '^env_file=' "$work_dir/backup-info.txt" | cut -d= -f2-) || true
env_ok=0
if [[ -n $env_file && $env_file != none ]]; then
  # Ditangkap dulu (bukan pipa ke grep -q): pipefail + SIGPIPE bisa membuat hasil salah
  env_listing=$(restic ls "$snapshot" "$env_file" 2>/dev/null || true)
  if [[ $env_listing == *"$env_file"* ]]; then
    env_ok=1
    log ".env.production ada di snapshot"
  else
    warn ".env.production tercatat dibackup tetapi tidak ada di snapshot"
  fi
else
  warn "snapshot ini tidak memuat .env.production (dibuat sebelum fitur ini, atau env tidak terbaca saat backup)"
fi

((failures == 0)) || die "$failures pemeriksaan gagal: backup TIDAK utuh"
log "Uji restore BERHASIL: snapshot ${snapshot:0:8} bisa direstore & jumlah baris cocok"
now=$(date --iso-8601=seconds 2>/dev/null || date)
write_status_json "$STATUS_FILE" s:state=ok "s:started_at=$STARTED_AT" "s:finished_at=$now" "s:last_success_at=$now" \
  "s:snapshot_id=${snapshot:0:8}" "n:tables=${#restored[@]}" "n:env_included=$env_ok"
ping_monitor "$PING_URL"
