# shellcheck shell=bash
# Fungsi bersama backup.sh & restore-test.sh. Di-source, bukan dijalankan langsung.
#
# Konfigurasi dibaca dari BACKUP_ENV_FILE (default /etc/omvi/backup.env, contoh di
# infra/backup/backup.env.example). Variabel yang sudah ada di environment tidak ditimpa.

OMVI_LOG_TAG="${OMVI_LOG_TAG:-omvi-backup}"

log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OMVI_LOG_TAG" "$*"; }
warn() { log "PERINGATAN: $*" >&2; }
# Pesan GAGAL terakhir: dicatat ke berkas status supaya tampil di aplikasi (menu Status Server)
OMVI_LAST_ERROR=""
die() {
  # shellcheck disable=SC2034 # dibaca oleh skrip yang men-source file ini (trap EXIT)
  OMVI_LAST_ERROR="$*"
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
  # Folder berkas status untuk aplikasi (ditulis di sini, dibaca container API read-only)
  HOST_STATUS_DIR="${HOST_STATUS_DIR:-/srv/omvi/host-status}"
  # Folder NAS yang WAJIB ter-mount sebelum backup berjalan (kosong = tidak diperiksa)
  BACKUP_REQUIRE_MOUNT="${BACKUP_REQUIRE_MOUNT:-}"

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

# Pastikan folder NAS benar-benar ter-mount. Tanpa ini, mount yang gagal membuat restic menulis ke
# folder kosong di disk lokal server (disk penuh, dan backup tampak berhasil padahal tidak ke NAS).
require_mount() {
  local path=${1:-}
  [[ -n $path ]] || return 0
  # Sentuh folder supaya mount x-systemd.automount ikut terpasang
  ls -- "$path" >/dev/null 2>&1 || true
  mountpoint -q -- "$path" || die "NAS belum ter-mount di $path (BACKUP_REQUIRE_MOUNT): backup dibatalkan supaya tidak menulis ke disk lokal"
}

# Bersihkan teks untuk berkas status: hanya karakter aman, maksimal 200 karakter.
status_text() {
  local s=${1:-}
  s=${s//[^A-Za-z0-9 ._:\/@()+=,-]/_}
  printf '%s' "${s:0:200}"
}

# Nilai string dari berkas status JSON buatan write_status_json (kosong bila tidak ada).
status_value() {
  local file=$1 key=$2
  [[ -r $file ]] || return 0
  sed -n "s/.*\"$key\":\"\([^\"]*\)\".*/\1/p" "$file" | head -n 1
}

# Tulis berkas status JSON untuk aplikasi, secara atomik (tulis sementara lalu rename), mode 644.
# Argumen: nama-berkas lalu pasangan "s:kunci=teks" (string, dibersihkan status_text) atau
# "n:kunci=angka". Gagal menulis hanya memberi peringatan: status tidak boleh menggagalkan backup.
write_status_json() {
  local name=$1 dir=$HOST_STATUS_DIR spec kind key value body="" tmp
  shift
  for spec in "$@"; do
    kind=${spec%%:*}
    key=${spec#*:}
    value=${key#*=}
    key=${key%%=*}
    [[ $key =~ ^[a-z_]+$ ]] || continue
    if [[ $kind == n ]]; then
      [[ $value =~ ^[0-9]+$ ]] || value=0
      body+=",\"$key\":$value"
    else
      body+=",\"$key\":\"$(status_text "$value")\""
    fi
  done
  # Folder normalnya dibuat infra/server/setup.sh (755, supaya container API bisa membacanya);
  # skrip ini berumask 077, jadi buat eksplisit dengan mode 755.
  [[ -d $dir ]] || install -d -m 0755 -- "$dir" 2>/dev/null || { warn "folder status $dir tidak bisa dibuat"; return 0; }
  tmp=$(mktemp "$dir/.$name.XXXXXX" 2>/dev/null) || { warn "folder status $dir tidak bisa ditulis"; return 0; }
  printf '{"v":1,"updated_at":"%s"%s}\n' "$(date --iso-8601=seconds 2>/dev/null || date)" "$body" >"$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$dir/$name" || warn "gagal menulis $dir/$name"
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

# ---------------------------------------------------------------------------
# Verifikasi backup: jumlah migrasi, checksum tabel terpilih, manifest file storage.
# Dipakai backup.sh (mencatat dari snapshot yang sama dengan dump), restore-test.sh (membandingkan
# dengan hasil restore) dan restore-drill.sh (latihan lokal tanpa restic).
# ---------------------------------------------------------------------------

# Tabel bisnis yang di-checksum (isi baris, bukan hanya jumlah); bisa diganti lewat BACKUP_CHECKSUM_TABLES.
# Tabel time-series sengaja tidak dimasukkan (besar, hanya dibandingkan jumlah barisnya).
# shellcheck disable=SC2034 # dipakai oleh skrip yang men-source file ini
CHECKSUM_TABLES_DEFAULT="settings packages customers subscriptions payments cash_transactions work_orders tickets"

# SQL: jumlah migrasi Drizzle yang sudah diterapkan (0 bila tabelnya belum ada). Satu baris keluaran.
# shellcheck disable=SC2034
MIGRATION_COUNT_SQL="SELECT CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NULL THEN '0' ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM drizzle.__drizzle_migrations', false, true, '')))[1]::text END;"

# SQL checksum tabel: satu baris "tabel=md5 tabel=md5 ...". Isi tiap baris di-hash (md5 dari teks baris), lalu
# hash-hash itu diurutkan dan di-hash lagi, jadi urutan fisik baris tidak berpengaruh. Tabel yang tidak ada dilewati.
# Argumen: daftar nama tabel dipisah spasi (divalidasi: hanya huruf kecil, angka, garis bawah).
checksum_sql() {
  local t list="" sql=""
  for t in $1; do
    [[ $t =~ ^[a-z_][a-z0-9_]*$ ]] || die "nama tabel checksum tidak valid: $t"
    list+="'$t',"
  done
  [[ -n $list ]] || { printf "SELECT '';\n"; return 0; }
  IFS= read -r -d '' sql <<'SQL' || true
SELECT coalesce(string_agg(format('%s=%s', t, (xpath('/row/n/text()', query_to_xml(format('SELECT md5(coalesce(string_agg(md5(x::text), '''' ORDER BY md5(x::text)), '''')) AS n FROM public.%I x', t), false, true, '')))[1]::text), ' ' ORDER BY t), '') FROM unnest(ARRAY[@LIST@]) AS t WHERE to_regclass('public.' || quote_ident(t)) IS NOT NULL;
SQL
  printf '%s' "${sql//@LIST@/${list%,}}"
}

# Bandingkan dua berkas TSV "kunci<TAB>nilai" (harapan vs hasil restore) dan cetak tabel perbandingan.
# Hasil: variabel COMPARE_FAILURES (jumlah kunci yang beda atau hilang). Kunci yang hanya ada di hasil diabaikan.
compare_tsv() {
  local label=$1 expected=$2 actual=$3 key want got status
  local -A have=()
  while IFS=$'\t' read -r key got; do
    [[ -n $key ]] && have[$key]=$got
  done <"$actual"
  COMPARE_FAILURES=0
  printf '%-28s %34s %34s  %s\n' "$label" BACKUP RESTORE STATUS
  while IFS=$'\t' read -r key want; do
    [[ -n $key ]] || continue
    got=${have[$key]:-HILANG}
    status=OK
    if [[ $got != "$want" ]]; then
      status=BEDA
      COMPARE_FAILURES=$((COMPARE_FAILURES + 1))
    fi
    printf '%-28s %34s %34s  %s\n' "$key" "$want" "$got" "$status"
  done <"$expected"
}

# Manifest folder storage: baris "path-relatif<TAB>ukuran<TAB>sha256" (sha256 "-" bila hash dimatikan).
# Argumen: folder, lalu 1 (dengan sha256, bawaan) atau 0 (hanya ukuran). Folder tidak ada = kosong.
storage_manifest() {
  local dir=$1 hash=${2:-1} file rel size sum
  [[ -d $dir ]] || return 0
  while IFS= read -r -d '' file; do
    rel=${file#"$dir"/}
    size=$(wc -c <"$file" | tr -d ' ')
    sum=-
    [[ $hash == 1 ]] && sum=$(sha256sum "$file" | cut -d' ' -f1)
    printf '%s\t%s\t%s\n' "$rel" "$size" "$sum"
  done < <(find "$dir" -type f -print0 | LC_ALL=C sort -z)
}

# Cocokkan folder hasil restore dengan manifest. Argumen: manifest, folder, mode "full" (file ekstra di folder juga
# dihitung beda) atau "subset" (hanya file yang ada di manifest ini diperiksa; untuk uji sampel).
# Hasil: variabel STORAGE_FAILURES dan STORAGE_CHECKED; setiap beda dicetak ke stderr.
verify_storage_dir() {
  local manifest=$1 dir=$2 mode=${3:-full} rel size sum actual_size actual_sum file
  local -A listed=()
  STORAGE_FAILURES=0
  STORAGE_CHECKED=0
  while IFS=$'\t' read -r rel size sum; do
    [[ -n $rel ]] || continue
    listed[$rel]=1
    STORAGE_CHECKED=$((STORAGE_CHECKED + 1))
    if [[ ! -f $dir/$rel ]]; then
      warn "file storage hilang di hasil restore: $rel"
      STORAGE_FAILURES=$((STORAGE_FAILURES + 1))
      continue
    fi
    actual_size=$(wc -c <"$dir/$rel" | tr -d ' ')
    if [[ $actual_size != "$size" ]]; then
      warn "ukuran file storage beda: $rel (manifest $size, restore $actual_size)"
      STORAGE_FAILURES=$((STORAGE_FAILURES + 1))
      continue
    fi
    if [[ $sum != - ]]; then
      actual_sum=$(sha256sum "$dir/$rel" | cut -d' ' -f1)
      if [[ $actual_sum != "$sum" ]]; then
        warn "sha256 file storage beda: $rel"
        STORAGE_FAILURES=$((STORAGE_FAILURES + 1))
      fi
    fi
  done <"$manifest"
  if [[ $mode == full && -d $dir ]]; then
    while IFS= read -r -d '' file; do
      rel=${file#"$dir"/}
      if [[ -z ${listed[$rel]:-} ]]; then
        warn "file storage tidak ada di manifest (ekstra di hasil restore): $rel"
        STORAGE_FAILURES=$((STORAGE_FAILURES + 1))
      fi
    done < <(find "$dir" -type f -print0)
  fi
}
