# shellcheck shell=bash
# Fungsi bersama backup.sh & restore-test.sh. Di-source, bukan dijalankan langsung.
#
# Konfigurasi dibaca dari BACKUP_ENV_FILE (default /etc/omvi/backup.env, contoh di
# infra/backup/backup.env.example). Variabel yang sudah ada di environment tidak ditimpa.

OMVI_LOG_TAG="${OMVI_LOG_TAG:-omvi-backup}"

log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OMVI_LOG_TAG" "$*"; }
warn() { log "PERINGATAN: $*" >&2; }
die() {
  log "GAGAL: $*" >&2
  exit 1
}

# Parser baris KEY=nilai (format env file Docker): tidak dieksekusi sebagai shell, jadi aman untuk
# nilai berisi $, `, spasi, dll. Tanda kutip pembungkus "..." / '...' dibuang.
# Hasil di variabel global ENV_KEY & ENV_VALUE; status 1 bila baris kosong/komentar/tidak valid.
_parse_env_line() {
  local line=${1%$'\r'}
  [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || return 1
  ENV_KEY=${BASH_REMATCH[2]}
  ENV_VALUE=${BASH_REMATCH[3]}
  if [[ $ENV_VALUE =~ ^\"(.*)\"$ || $ENV_VALUE =~ ^\'(.*)\'$ ]]; then
    ENV_VALUE=${BASH_REMATCH[1]}
  fi
  return 0
}

# Ekspor semua KEY=nilai dari file (kecuali yang sudah di-set di environment).
load_env_file() {
  local file=$1 line n=0
  [[ -r $file ]] || die "file konfigurasi tidak bisa dibaca: $file"
  while IFS= read -r line || [[ -n $line ]]; do
    n=$((n + 1))
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    if ! _parse_env_line "$line"; then
      # Isi baris tidak ditampilkan: bisa berisi rahasia
      warn "$file baris $n bukan format KEY=nilai, diabaikan"
      continue
    fi
    [[ -n ${!ENV_KEY+x} ]] && continue
    export "$ENV_KEY=$ENV_VALUE"
  done <"$file"
}

# Cetak nilai satu variabel dari env file tanpa mengekspor apa pun (baris terakhir yang menang).
env_value() {
  local file=$1 key=$2 line value=""
  [[ -r $file ]] || return 0
  while IFS= read -r line || [[ -n $line ]]; do
    _parse_env_line "$line" && [[ $ENV_KEY == "$key" ]] && value=$ENV_VALUE
  done <"$file"
  printf '%s' "$value"
}

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "perintah '$cmd' tidak ditemukan (lihat docs/deploy.md)"
  done
}

# Muat konfigurasi & isi nilai default. Dipanggil sekali di awal skrip.
load_config() {
  local script_dir
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-/etc/omvi/backup.env}"
  load_env_file "$BACKUP_ENV_FILE"

  OMVI_DIR="${OMVI_DIR:-$(cd "$script_dir/../.." && pwd)}"
  OMVI_ENV_FILE="${OMVI_ENV_FILE:-$OMVI_DIR/.env.production}"
  [[ -r $OMVI_ENV_FILE ]] || die "env produksi tidak bisa dibaca: $OMVI_ENV_FILE"
  export OMVI_ENV_FILE

  if [[ -z ${OMVI_STORAGE_DIR:-} ]]; then
    OMVI_STORAGE_DIR="$(env_value "$OMVI_ENV_FILE" OMVI_STORAGE_DIR)"
  fi
  OMVI_STORAGE_DIR="${OMVI_STORAGE_DIR:-/srv/omvi/storage}"
  BACKUP_STAGING_DIR="${BACKUP_STAGING_DIR:-/srv/omvi/backups}"
  BACKUP_HOST="${BACKUP_HOST:-omvi-erp}"
  BACKUP_TAG="${BACKUP_TAG:-omvi}"

  [[ -n ${RESTIC_REPOSITORY:-}${RESTIC_REPOSITORY_FILE:-} ]] || die "RESTIC_REPOSITORY belum diisi di $BACKUP_ENV_FILE"
  [[ -n ${RESTIC_PASSWORD:-}${RESTIC_PASSWORD_FILE:-}${RESTIC_PASSWORD_COMMAND:-} ]] ||
    die "RESTIC_PASSWORD_FILE / RESTIC_PASSWORD belum diisi di $BACKUP_ENV_FILE"
}

# docker compose untuk stack produksi (nama project dari file compose, atau COMPOSE_PROJECT_NAME)
omvi_compose() {
  docker compose -f "$OMVI_DIR/infra/docker-compose.prod.yml" --env-file "$OMVI_ENV_FILE" "$@"
}

# Cegah dua proses yang sama berjalan bersamaan (mis. timer + manual).
acquire_lock() {
  local name=$1 dir="${LOCK_DIR:-/run/lock}"
  [[ -d $dir && -w $dir ]] || dir="${TMPDIR:-/tmp}"
  exec 9>"$dir/$name.lock"
  flock -n 9 || die "$name lain masih berjalan (lock $dir/$name.lock)"
}

# Pastikan repo restic sudah di-init. Sengaja TIDAK init otomatis: salah ketik URL repo
# lebih baik gagal daripada diam-diam membuat repo baru.
check_restic_repo() {
  restic cat config >/dev/null 2>&1 ||
    die "repo restic tidak bisa dibuka (belum 'restic init', password salah, atau remote tidak terjangkau)"
}

# Ping monitor opsional (format healthchecks.io: URL, URL/start, URL/fail).
ping_monitor() {
  local url=$1 suffix=${2:-}
  [[ -n $url ]] || return 0
  command -v curl >/dev/null 2>&1 || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${url%/}$suffix" || warn "gagal menghubungi URL monitor"
}

# SQL: jumlah baris semua tabel di schema public, satu baris "tabel=jumlah tabel=jumlah ...".
# Hypertable TimescaleDB terhitung lewat tabel induknya (chunk ada di schema internal).
# shellcheck disable=SC2034 # dipakai oleh skrip yang men-source file ini
ROW_COUNT_SQL="SELECT coalesce(string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text), ' ' ORDER BY c.relname), '') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');"

# "a=1 b=2" -> baris "a<TAB>1"
counts_to_tsv() {
  local pair pairs=()
  read -r -a pairs <<<"$1"
  for pair in "${pairs[@]}"; do
    printf '%s\t%s\n' "${pair%%=*}" "${pair#*=}"
  done
}
