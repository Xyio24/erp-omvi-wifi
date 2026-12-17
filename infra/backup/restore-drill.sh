#!/usr/bin/env bash
# Latihan restore LOKAL (tanpa restic): dump satu database di container Postgres -> restore ke database
# SEMENTARA di server yang sama -> bandingkan jumlah migrasi, jumlah baris semua tabel, checksum tabel bisnis,
# dan (opsional) manifest folder storage. Dipakai untuk latihan bulanan di mesin uji / staging serta untuk
# mengukur lama restore (RTO). Pada server produksi, uji restore sungguhan dari NAS tetap restore-test.sh.
#
#   infra/backup/restore-drill.sh --container omvi-postgres-1 --db omvi_load [--user omvi] \
#       [--storage-dir /srv/omvi/storage] [--restored-storage-dir /tmp/hasil-restore] [--keep]
#
# Database sumber tidak diubah (hanya dibaca). Database sementara bernama <db>_restore_drill dan WAJIB berakhiran
# _restore_drill (skrip menghapusnya di akhir); bila sudah ada, dihapus lebih dulu. Database sumber harus diam
# selama latihan (jumlah baris & checksum dihitung sebelum dump dan dibandingkan dengan hasil restore).
# Exit 0 = restore utuh; selain itu = ada yang beda.
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/lib.sh"
OMVI_LOG_TAG=omvi-restore-drill

container="" db="" pg_user="omvi" storage_dir="" restored_storage="" keep=0 scratch=""
checksum_tables="${BACKUP_CHECKSUM_TABLES:-$CHECKSUM_TABLES_DEFAULT}"
storage_hash="${BACKUP_STORAGE_HASH:-1}"

usage() {
  sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-1}"
}

while (($# > 0)); do
  case $1 in
    --container) container=${2:-}; shift 2 ;;
    --db) db=${2:-}; shift 2 ;;
    --user) pg_user=${2:-}; shift 2 ;;
    --storage-dir) storage_dir=${2:-}; shift 2 ;;
    --restored-storage-dir) restored_storage=${2:-}; shift 2 ;;
    --scratch-db) scratch=${2:-}; shift 2 ;;
    --keep) keep=1; shift ;;
    -h | --help) usage 0 ;;
    *) printf 'Argumen tidak dikenal: %s\n' "$1" >&2; usage ;;
  esac
done

[[ -n $container && -n $db ]] || usage
[[ $db =~ ^[a-z][a-z0-9_]*$ ]] || die "nama database tidak valid: $db"
[[ $container =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die "nama container tidak valid: $container"
[[ $pg_user =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "nama user tidak valid: $pg_user"
scratch=${scratch:-${db}_restore_drill}
[[ $scratch =~ ^[a-z][a-z0-9_]*_restore_drill$ ]] || die "database sementara harus berakhiran _restore_drill: $scratch"
[[ $scratch != "$db" ]] || die "database sementara tidak boleh sama dengan sumber"
[[ -z $storage_dir || -d $storage_dir ]] || die "folder storage tidak ada: $storage_dir"
[[ -z $restored_storage || -n $storage_dir ]] || die "--restored-storage-dir butuh --storage-dir"
require_cmd docker sha256sum sort

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/omvi-restore-drill.XXXXXX")"
on_exit() {
  local status=$1
  if ((keep == 0)); then
    pg postgres -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null 2>&1 || true
  fi
  rm -rf "$work_dir"
  ((status == 0)) || log "Latihan restore GAGAL (exit $status)" >&2
}
trap 'on_exit $?' EXIT
trap 'log "error di baris $LINENO" >&2' ERR

# psql di container: argumen pertama = nama database, sisanya diteruskan (mis. -c "SQL")
pg() {
  local database=$1
  shift
  MSYS_NO_PATHCONV=1 docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$pg_user" -d "$database" "$@"
}

snapshot_checks() {
  local database=$1 out=$2
  {
    printf 'migrations\t%s\n' "$(pg "$database" -c "$MIGRATION_COUNT_SQL")"
    counts_to_tsv "$(pg "$database" -c "$(checksum_sql "$checksum_tables")")" | sed 's/^/checksum:/'
  } >"$out"
}

log "Sumber: $db (container $container); sementara: $scratch"
pg "$db" -c "SELECT 1" >/dev/null || die "tidak bisa terhubung ke database sumber $db"

log "Menghitung jumlah baris, migrasi & checksum sumber..."
counts_to_tsv "$(pg "$db" -c "$ROW_COUNT_SQL")" >"$work_dir/row-counts.tsv"
snapshot_checks "$db" "$work_dir/checks.tsv"
log "$(wc -l <"$work_dir/row-counts.tsv" | tr -d ' ') tabel, $(grep -c '^checksum:' "$work_dir/checks.tsv" || true) tabel di-checksum"

if [[ -n $storage_dir ]]; then
  log "Manifest storage (sha256=$storage_hash)..."
  storage_manifest "$storage_dir" "$storage_hash" >"$work_dir/storage-manifest.tsv"
  log "$(wc -l <"$work_dir/storage-manifest.tsv" | tr -d ' ') file di manifest"
fi

started=$(date +%s)
log "pg_dump..."
MSYS_NO_PATHCONV=1 docker exec -i "$container" pg_dump -U "$pg_user" -d "$db" --format=custom --compress=0 >"$work_dir/omvi.dump"
dump_bytes=$(wc -c <"$work_dir/omvi.dump" | tr -d ' ')
dumped=$(date +%s)
log "Dump: $dump_bytes byte dalam $((dumped - started)) detik"

pg postgres -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null
pg postgres -c "CREATE DATABASE \"$scratch\"" >/dev/null
# TimescaleDB: restore harus diapit pre_restore/post_restore
pg "$scratch" -c "CREATE EXTENSION IF NOT EXISTS timescaledb" -c "SELECT timescaledb_pre_restore()" >/dev/null
log "pg_restore ke $scratch..."
MSYS_NO_PATHCONV=1 docker exec -i "$container" pg_restore -U "$pg_user" -d "$scratch" --no-owner --no-acl --exit-on-error <"$work_dir/omvi.dump"
pg "$scratch" -c "SELECT timescaledb_post_restore()" >/dev/null
restored=$(date +%s)
log "Restore selesai dalam $((restored - dumped)) detik (total $((restored - started)) detik)"

failures=0
log "Membandingkan jumlah baris..."
counts_to_tsv "$(pg "$scratch" -c "$ROW_COUNT_SQL")" >"$work_dir/restored-counts.tsv"
compare_tsv "TABEL" "$work_dir/row-counts.tsv" "$work_dir/restored-counts.tsv" >"$work_dir/compare-counts.txt"
failures=$((failures + COMPARE_FAILURES))
# Cetak hanya ringkasan: tabel yang beda/hilang
grep -E 'BEDA|HILANG' "$work_dir/compare-counts.txt" || log "Jumlah baris $(($(wc -l <"$work_dir/compare-counts.txt") - 1)) tabel: semua cocok"

log "Membandingkan jumlah migrasi & checksum tabel..."
snapshot_checks "$scratch" "$work_dir/restored-checks.tsv"
compare_tsv "PEMERIKSAAN" "$work_dir/checks.tsv" "$work_dir/restored-checks.tsv"
failures=$((failures + COMPARE_FAILURES))

if [[ -n $storage_dir ]]; then
  log "Membandingkan manifest storage..."
  if [[ -z $restored_storage ]]; then
    # Tanpa folder hasil restore sungguhan: salin folder sumber sebagai pengganti (menguji manifest & penyalinan)
    restored_storage="$work_dir/storage-restored"
    cp -a "$storage_dir" "$restored_storage"
  fi
  verify_storage_dir "$work_dir/storage-manifest.tsv" "$restored_storage" full
  log "File storage diperiksa: $STORAGE_CHECKED, beda: $STORAGE_FAILURES"
  failures=$((failures + STORAGE_FAILURES))
fi

((failures == 0)) || die "$failures pemeriksaan gagal: restore TIDAK utuh"
log "Latihan restore BERHASIL: $db -> $scratch utuh (migrasi, jumlah baris, checksum$([[ -n $storage_dir ]] && echo ', storage'))"
