#!/usr/bin/env bash
# Pemeriksaan kesiapan produksi OMVI ERP (preflight). TIDAK DESTRUKTIF: hanya membaca (env file, df, docker
# version/compose config, systemctl, berkas status); tidak mengubah apa pun dan tidak menjalankan container.
# Jalankan SEBELUM `up -d` pertama, setelah setiap perubahan .env.production, dan sebelum go-live:
#
#   ./infra/prod.sh preflight                    # semua pemeriksaan
#   ./infra/preflight.sh --checks env,ports      # sebagian saja
#   ./infra/preflight.sh --strict                # peringatan juga dianggap gagal
#
# Opsi:
#   --env-file <path>   default: $OMVI_ENV_FILE atau <repo>/.env.production
#   --checks <daftar>   dipisah koma dari: env, system, docker, ports, backup (default: semuanya)
#   --strict            exit 1 juga bila ada PERINGATAN
#   -h, --help
# Exit 0 = tidak ada GAGAL; 1 = ada GAGAL (atau PERINGATAN pada --strict); 2 = salah pakai.
#
# Batas yang bisa diatur lewat environment (bawaan): PREFLIGHT_MIN_DISK_FAIL_GB=5, PREFLIGHT_MIN_DISK_WARN_GB=20,
# PREFLIGHT_MIN_MEM_MB=3500, PREFLIGHT_MAX_BACKUP_AGE_HOURS=36, BACKUP_ENV_FILE=/etc/omvi/backup.env.
# Panduan: docs/deploy.md bagian "Preflight produksi".
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/backup/lib.sh"

ENV_FILE="${OMVI_ENV_FILE:-$REPO_DIR/.env.production}"
CHECKS="env,system,docker,ports,backup"
STRICT=0

usage() {
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-2}"
}

while (($# > 0)); do
  case $1 in
    --env-file) ENV_FILE=${2:?--env-file butuh path}; shift 2 ;;
    --checks) CHECKS=${2:?--checks butuh daftar}; shift 2 ;;
    --strict) STRICT=1; shift ;;
    -h | --help) usage 0 ;;
    *) printf 'Argumen tidak dikenal: %s\n' "$1" >&2; usage 2 ;;
  esac
done

for c in ${CHECKS//,/ }; do
  case $c in env | system | docker | ports | backup) ;; *) printf 'Pemeriksaan tidak dikenal: %s\n' "$c" >&2; usage 2 ;; esac
done
want() { [[ ,$CHECKS, == *",$1,"* ]]; }

N_OK=0
N_WARN=0
N_FAIL=0
ok() { N_OK=$((N_OK + 1)); printf '[OK]         %s\n' "$*"; }
warning() { N_WARN=$((N_WARN + 1)); printf '[PERINGATAN] %s\n' "$*"; }
fail() { N_FAIL=$((N_FAIL + 1)); printf '[GAGAL]      %s\n' "$*"; }
section() { printf '\n== %s ==\n' "$*"; }

# ---------------------------------------------------------------------------
# Pembantu
# ---------------------------------------------------------------------------

declare -A ENVV=()
declare -A DOCUMENTED=()

# Baca env file ke ENVV (nilai terakhir menang) dan daftar kunci terdokumentasi dari file contoh.
load_env() {
  local line key
  ENVV=()
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    if _parse_env_line "$line"; then
      ENVV[$ENV_KEY]=$ENV_VALUE
    else
      INVALID_LINES+=("$LINE_NO")
    fi
    LINE_NO=$((LINE_NO + 1))
  done <"$ENV_FILE"

  local example="$REPO_DIR/.env.production.example"
  if [[ -r $example ]]; then
    while IFS= read -r line || [[ -n $line ]]; do
      if [[ $line =~ ^#?[[:space:]]*([A-Z][A-Z0-9_]*)= ]]; then
        key=${BASH_REMATCH[1]}
        DOCUMENTED[$key]=1
      fi
    done <"$example"
  fi
}
INVALID_LINES=()
LINE_NO=1

val() { printf '%s' "${ENVV[$1]:-}"; }

# Versi a >= b? (sort -V)
version_ge() { [[ $(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1) == "$2" ]]; }

# Nilai yang jelas masih placeholder / lemah (huruf kecil)
is_placeholder() {
  local v=${1,,}
  [[ -z $v ]] && return 0
  [[ $v =~ ^(changeme|change-me|change_me|ganti|gantiini|ganti-ini|password|passw0rd|rahasia|secret|example|contoh|todo|xxx+|123456|12345678|isi-di-sini|isi_di_sini)$ ]] && return 0
  [[ $v == *changeme* || $v == *ganti-* || $v == *isi-* || $v == *placeholder* || $v == *contoh-rahasia* ]] && return 0
  return 1
}

# Host dari URL (tanpa port)
url_host() {
  local u=${1#*://}
  u=${u%%/*}
  u=${u%%:*}
  printf '%s' "$u"
}

is_loopback_or_example_host() {
  local h=${1,,}
  [[ $h == localhost || $h == 127.* || $h == "::1" || $h == example.com || $h == *.example.com || $h == example.org || $h == *.example.org || $h == *.local ]]
}

free_gb() { # path -> GB bebas (bulat), kosong bila tak terbaca
  local kb
  kb=$(df -Pk -- "$1" 2>/dev/null | awk 'NR==2 {print $4}') || true
  [[ $kb =~ ^[0-9]+$ ]] || return 0
  printf '%s' "$((kb / 1024 / 1024))"
}

# ---------------------------------------------------------------------------
# 1. Env produksi
# ---------------------------------------------------------------------------
check_env() {
  section "Env produksi ($ENV_FILE)"
  if [[ ! -r $ENV_FILE ]]; then
    fail "env file tidak ada / tidak bisa dibaca: $ENV_FILE (salin dari .env.production.example)"
    return 0
  fi
  local mode
  mode=$(stat -c '%a' -- "$ENV_FILE" 2>/dev/null || true)
  if [[ $mode =~ ^[0-7]{3,4}$ ]]; then
    if ((8#${mode: -2} == 0)); then
      ok "izin file $mode (hanya pemilik)"
    else
      warning "izin file $mode: grup/lainnya bisa membaca rahasia; jalankan chmod 600 $ENV_FILE"
    fi
  fi
  if git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    if git -C "$REPO_DIR" check-ignore -q -- "$ENV_FILE" 2>/dev/null || [[ $ENV_FILE != "$REPO_DIR"/* ]]; then
      ok "env file tidak ikut git (di-gitignore / di luar repo)"
    else
      fail "env file TIDAK di-gitignore: bisa ikut ter-commit ke repo publik"
    fi
  fi

  load_env
  if ((${#INVALID_LINES[@]} > 0)); then
    warning "baris bukan format KEY=nilai (diabaikan): ${INVALID_LINES[*]}"
  fi

  # Wajib diisi
  local key missing=()
  for key in POSTGRES_PASSWORD VALKEY_PASSWORD BETTER_AUTH_SECRET BETTER_AUTH_URL WEB_ORIGIN OMVI_ENCRYPTION_KEY; do
    [[ -n $(val "$key") ]] || missing+=("$key")
  done
  if ((${#missing[@]} > 0)); then
    fail "wajib diisi tetapi kosong: ${missing[*]}"
  else
    ok "semua variabel wajib terisi"
  fi

  # Format & kekuatan rahasia
  local v
  v=$(val BETTER_AUTH_SECRET)
  if [[ -n $v ]]; then
    if ((${#v} < 32)); then fail "BETTER_AUTH_SECRET kurang dari 32 karakter (openssl rand -base64 32)"; else ok "BETTER_AUTH_SECRET >= 32 karakter"; fi
  fi
  v=$(val OMVI_ENCRYPTION_KEY)
  if [[ -n $v ]]; then
    local bytes
    bytes=$(printf '%s' "$v" | base64 -d 2>/dev/null | wc -c | tr -d ' ') || bytes=0
    if [[ $bytes == 32 ]]; then ok "OMVI_ENCRYPTION_KEY = 32 byte base64"; else fail "OMVI_ENCRYPTION_KEY harus 32 byte dalam base64 (openssl rand -base64 32), terbaca ${bytes:-0} byte"; fi
  fi
  v=$(val POSTGRES_PASSWORD)
  if [[ -n $v ]]; then
    if ((${#v} < 16)); then
      fail "POSTGRES_PASSWORD kurang dari 16 karakter (openssl rand -hex 32)"
    elif [[ ! $v =~ ^[A-Za-z0-9._~-]+$ ]]; then
      fail "POSTGRES_PASSWORD berisi karakter yang merusak URL koneksi (pakai hex: openssl rand -hex 32)"
    else
      ok "POSTGRES_PASSWORD kuat & aman di URL"
    fi
  fi

  # Password Valkey (keputusan #131): wajib di produksi (kosong = nilai contoh = GAGAL di daftar wajib di atas),
  # kuat, aman di URL koneksi; nilai placeholder (changeme, dll.) ditolak oleh pemeriksaan rahasia contoh di bawah
  v=$(val VALKEY_PASSWORD)
  if [[ -n $v ]]; then
    if ((${#v} < 16)); then
      fail "VALKEY_PASSWORD kurang dari 16 karakter (openssl rand -hex 32)"
    elif [[ ! $v =~ ^[A-Za-z0-9._~-]+$ ]]; then
      fail "VALKEY_PASSWORD berisi karakter yang merusak URL koneksi (pakai hex: openssl rand -hex 32)"
    else
      ok "VALKEY_PASSWORD kuat & aman di URL"
    fi
  fi

  # Rahasia tidak boleh masih contoh / placeholder, dan tidak dipakai ulang
  local secret_keys=(POSTGRES_PASSWORD VALKEY_PASSWORD BETTER_AUTH_SECRET OMVI_ENCRYPTION_KEY WAHA_API_KEY WAHA_DASHBOARD_PASSWORD WAHA_WEBHOOK_HMAC_KEY CLOUDFLARE_TUNNEL_TOKEN GENIEACS_JWT_SECRET)
  local weak=() seen_key
  local -A seen=()
  for key in "${secret_keys[@]}"; do
    v=$(val "$key")
    [[ -n $v ]] || continue
    if is_placeholder "$v"; then weak+=("$key"); fi
    if [[ -n ${seen[$v]:-} ]]; then
      seen_key=${seen[$v]}
      fail "$key sama dengan $seen_key: tiap rahasia harus unik"
    fi
    seen[$v]=$key
  done
  if ((${#weak[@]} > 0)); then
    fail "masih berisi nilai contoh/lemah: ${weak[*]}"
  else
    ok "tidak ada rahasia yang masih nilai contoh"
  fi

  # URL & origin: https, bukan contoh
  local url origin host bad=0
  url=$(val BETTER_AUTH_URL)
  if [[ -n $url ]]; then
    host=$(url_host "$url")
    if [[ $url != https://* ]]; then
      fail "BETTER_AUTH_URL harus https:// (cookie sesi Secure tidak bertahan di http)"; bad=1
    elif is_loopback_or_example_host "$host"; then
      fail "BETTER_AUTH_URL masih alamat contoh/lokal ($host)"; bad=1
    fi
  fi
  v=$(val WEB_ORIGIN)
  if [[ -n $v ]]; then
    local listed=0
    for origin in ${v//,/ }; do
      if [[ $origin != https://* ]]; then
        fail "WEB_ORIGIN berisi origin non-https: $origin"; bad=1
      elif is_loopback_or_example_host "$(url_host "$origin")"; then
        fail "WEB_ORIGIN berisi alamat contoh/lokal: $origin"; bad=1
      fi
      [[ -n $url && ${origin%/} == "${url%/}" ]] && listed=1
    done
    if [[ -n $url && $listed == 0 ]]; then
      warning "BETTER_AUTH_URL ($url) tidak tercantum di WEB_ORIGIN: login dari alamat itu akan ditolak CORS"
    fi
  fi
  ((bad == 0)) && [[ -n $url && -n $v ]] && ok "BETTER_AUTH_URL & WEB_ORIGIN https dan bukan alamat contoh"

  # Kunci yang tidak dikenal (salah ketik)
  if ((${#DOCUMENTED[@]} > 0)); then
    local unknown=()
    for key in "${!ENVV[@]}"; do
      [[ -n ${DOCUMENTED[$key]:-} ]] || unknown+=("$key")
    done
    if ((${#unknown[@]} > 0)); then
      mapfile -t unknown < <(printf '%s\n' "${unknown[@]}" | sort)
      warning "kunci tidak ada di .env.production.example (salah ketik?): ${unknown[*]}"
    else
      ok "semua kunci dikenal (sesuai .env.production.example)"
    fi
  fi

  # Variabel menurut profile
  local profiles
  profiles=",$(val COMPOSE_PROFILES),"
  profiles=${profiles// /}
  if [[ $profiles == *,wa,* ]]; then
    local wmiss=()
    for key in WAHA_API_KEY WAHA_DASHBOARD_PASSWORD WAHA_WEBHOOK_HMAC_KEY; do [[ -n $(val "$key") ]] || wmiss+=("$key"); done
    if ((${#wmiss[@]} > 0)); then fail "profile wa aktif tetapi kosong: ${wmiss[*]}"; else
      v=$(val WAHA_WEBHOOK_HMAC_KEY)
      if ((${#v} < 16)); then fail "WAHA_WEBHOOK_HMAC_KEY kurang dari 16 karakter"; else ok "profile wa: variabel WAHA lengkap"; fi
    fi
  fi
  if [[ $profiles == *,tunnel,* ]]; then
    if [[ -n $(val CLOUDFLARE_TUNNEL_TOKEN) ]]; then ok "profile tunnel: token terisi"; else fail "profile tunnel aktif tetapi CLOUDFLARE_TUNNEL_TOKEN kosong"; fi
  fi
  if [[ $profiles == *,acs-ui,* ]]; then
    v=$(val GENIEACS_JWT_SECRET)
    if ((${#v} < 32)); then fail "profile acs-ui aktif: GENIEACS_JWT_SECRET minimal 32 karakter"; else ok "profile acs-ui: GENIEACS_JWT_SECRET terisi"; fi
  fi

  # Ingress NPM & alamat bind
  local npm_bind trusted caddy_bind site isolir_bind
  npm_bind=$(val NPM_BIND); npm_bind=${npm_bind:-127.0.0.1}
  trusted=$(val TRUSTED_PROXY); trusted=${trusted:-127.0.0.1}
  caddy_bind=$(val CADDY_BIND); caddy_bind=${caddy_bind:-127.0.0.1}
  site=$(val SITE_ADDRESS); site=${site:-:80}
  isolir_bind=$(val ISOLIR_BIND); isolir_bind=${isolir_bind:-127.0.0.1}
  if [[ $profiles != *,tunnel,* ]]; then
    if [[ $npm_bind == 127.0.0.1 ]]; then
      warning "NPM_BIND masih 127.0.0.1: Nginx Proxy Manager di LAN tidak bisa menjangkau server (isi IP LAN server)"
    elif [[ $trusted == 127.0.0.1 ]]; then
      fail "NPM_BIND=$npm_bind tetapi TRUSTED_PROXY masih 127.0.0.1: listener NPM menolak semua sambungan (isi IP NPM)"
    else
      ok "ingress NPM: bind $npm_bind, hanya melayani $trusted"
    fi
  fi
  if [[ $npm_bind == 0.0.0.0 ]]; then warning "NPM_BIND=0.0.0.0 membuka listener NPM ke semua antarmuka: pakai IP LAN server"; fi
  if [[ $caddy_bind == 0.0.0.0 && $site == :* ]]; then
    warning "CADDY_BIND=0.0.0.0 dengan SITE_ADDRESS=$site: HTTP polos terbuka ke semua alamat (isi nama domain untuk HTTPS, atau pakai 127.0.0.1)"
  fi
  if [[ $isolir_bind == 0.0.0.0 ]]; then
    fail "ISOLIR_BIND=0.0.0.0: listener halaman isolir tidak boleh terbuka ke semua alamat (isi IP LAN server)"
  fi
  if [[ $isolir_bind != 127.0.0.1 && $(val ISOLIR_ALLOWED_NETS) == "" ]]; then
    warning "ISOLIR_BIND=$isolir_bind tetapi ISOLIR_ALLOWED_NETS kosong/bawaan: listener isolir menolak semua sambungan"
  fi
  local acs_bind
  acs_bind=$(val ACS_CWMP_BIND)
  if [[ $profiles == *,acs,* && ${acs_bind:-127.0.0.1} == 0.0.0.0 ]]; then
    fail "ACS_CWMP_BIND=0.0.0.0: port CWMP tidak boleh terbuka ke semua alamat tanpa firewall"
  fi

  # Folder data di host
  local storage status approval
  storage=$(val OMVI_STORAGE_DIR); storage=${storage:-/srv/omvi/storage}
  status=$(val OMVI_HOST_STATUS_DIR); status=${status:-/srv/omvi/host-status}
  approval=$(val OMVI_HOST_APPROVAL_DIR); approval=${approval:-/srv/omvi/host-approval}
  if [[ -d $storage ]]; then
    local owner
    owner=$(stat -c '%u' -- "$storage" 2>/dev/null || true)
    if [[ -w $storage || $owner == 10001 ]]; then
      if [[ $owner == 10001 || -z $owner ]]; then ok "folder storage ada ($storage)"; else warning "folder storage $storage dimiliki uid $owner, container api memakai uid 10001 (jalankan infra/server/setup.sh)"; fi
    else
      warning "folder storage $storage tidak bisa ditulis oleh user ini; pastikan dimiliki uid 10001"
    fi
  else
    fail "folder storage tidak ada: $storage (dibuat infra/server/setup.sh; compose menolak mulai tanpanya)"
  fi
  if [[ -d $status ]]; then ok "folder status host ada ($status)"; else warning "folder status host tidak ada: $status (menu Status Server tidak akan terisi)"; fi
  if [[ -d $approval ]]; then ok "folder persetujuan reboot ada ($approval)"; else warning "folder persetujuan reboot tidak ada: $approval"; fi
  return 0
}

# ---------------------------------------------------------------------------
# 2. Sistem: disk, memori, jam
# ---------------------------------------------------------------------------
check_system() {
  section "Sistem"
  local fail_gb=${PREFLIGHT_MIN_DISK_FAIL_GB:-5} warn_gb=${PREFLIGHT_MIN_DISK_WARN_GB:-20}
  local storage path gb label
  [[ -r $ENV_FILE ]] && storage=$(env_value "$ENV_FILE" OMVI_STORAGE_DIR)
  storage=${storage:-/srv/omvi/storage}
  local -A done_paths=()
  for path in / "$storage" /var/lib/docker /srv/omvi; do
    [[ -d $path ]] || continue
    gb=$(free_gb "$path")
    [[ -n $gb ]] || { warning "ruang disk $path tidak terbaca"; continue; }
    label="$path ($gb GB bebas)"
    [[ -n ${done_paths[$label]:-} ]] && continue
    done_paths[$label]=1
    if ((gb < fail_gb)); then
      fail "disk hampir penuh: $label, minimal $fail_gb GB"
    elif ((gb < warn_gb)); then
      warning "ruang disk menipis: $label, disarankan >= $warn_gb GB"
    else
      ok "ruang disk cukup: $label"
    fi
  done

  local mem_mb
  mem_mb=$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || true)
  if [[ $mem_mb =~ ^[0-9]+$ ]]; then
    if ((mem_mb < ${PREFLIGHT_MIN_MEM_MB:-3500})); then warning "RAM ${mem_mb} MB: disarankan >= 4 GB (Postgres + Valkey + api + worker)"; else ok "RAM ${mem_mb} MB"; fi
  else
    warning "RAM tidak terbaca (/proc/meminfo)"
  fi

  if command -v timedatectl >/dev/null 2>&1; then
    local synced tz
    synced=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)
    tz=$(timedatectl show -p Timezone --value 2>/dev/null || true)
    if [[ $synced == yes ]]; then
      ok "jam tersinkron NTP"
    elif [[ $synced == no ]]; then
      fail "jam server TIDAK tersinkron NTP (chrony/systemd-timesyncd): tanggal jatuh tempo & jadwal backup bisa meleset"
    else
      warning "status sinkron jam tidak terbaca (timedatectl)"
    fi
    if [[ -n $tz && $tz != Asia/Jakarta ]]; then warning "zona waktu server $tz, bukan Asia/Jakarta (jadwal backup 02:00 WIB memakai zona eksplisit, tetapi log akan membingungkan)"; fi
  else
    warning "timedatectl tidak ada: sinkron jam tidak bisa diperiksa"
  fi
  return 0
}

# ---------------------------------------------------------------------------
# 3. Docker & compose
# ---------------------------------------------------------------------------
check_docker() {
  section "Docker"
  if ! command -v docker >/dev/null 2>&1; then
    fail "docker tidak terpasang (lihat docs/deploy.md bagian 3)"
    return 0
  fi
  local server compose
  server=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
  if [[ -z $server ]]; then
    fail "daemon Docker tidak terjangkau (service docker mati, atau user ini bukan anggota grup docker)"
    return 0
  fi
  if version_ge "$server" "24.0"; then ok "Docker Engine $server"; else fail "Docker Engine $server terlalu lama (butuh >= 24.0)"; fi
  compose=$(docker compose version --short 2>/dev/null || true)
  compose=${compose#v}
  if [[ -z $compose ]]; then
    fail "plugin docker compose tidak ada"
  elif version_ge "$compose" "2.24"; then
    ok "Docker Compose $compose"
  else
    fail "Docker Compose $compose terlalu lama (butuh >= 2.24 untuk env_file required: dan merge YAML)"
  fi
  return 0
}

# ---------------------------------------------------------------------------
# 4. Port: hanya yang disengaja yang terbuka
# ---------------------------------------------------------------------------

# Dari keluaran `docker compose config` (YAML hasil resolusi) cetak "layanan<TAB>host_ip<TAB>published<TAB>target".
# host_ip kosong = semua antarmuka (dicetak "-": IFS tab memadatkan kolom kosong saat read).
compose_ports() {
  awk '
    function flush() { if (have) print svc "\t" (ip == "" ? "-" : ip) "\t" pub "\t" tgt; have = 0; ip = ""; pub = ""; tgt = "" }
    function kv(s,   k, v) {
      k = s; sub(/:.*/, "", k)
      v = s; sub(/^[^:]*:[ ]*/, "", v); gsub(/"/, "", v)
      if (k == "host_ip") ip = v; else if (k == "published") pub = v; else if (k == "target") tgt = v
    }
    /^services:/ { in_services = 1; next }
    /^[A-Za-z]/ { flush(); in_services = 0; in_ports = 0; next }
    in_services && /^  [A-Za-z0-9_-]+:[ \t]*$/ { flush(); in_ports = 0; svc = $1; sub(/:$/, "", svc); next }
    in_services && /^    ports:/ { flush(); in_ports = 1; next }
    in_services && /^    [A-Za-z]/ { flush(); in_ports = 0; next }
    in_services && in_ports && /^      - / { flush(); have = 1; s = $0; sub(/^      - /, "", s); kv(s); next }
    in_services && in_ports && have && /^        [A-Za-z_]+:/ { s = $0; sub(/^        /, "", s); kv(s); next }
    END { flush() }
  '
}

check_ports() {
  section "Port yang dipublikasikan"
  if ! command -v docker >/dev/null 2>&1; then
    fail "docker tidak terpasang: konfigurasi compose tidak bisa diperiksa"
    return 0
  fi
  if [[ ! -r $ENV_FILE ]]; then
    fail "env file tidak terbaca: konfigurasi compose tidak bisa diperiksa"
    return 0
  fi
  local resolved
  if ! resolved=$(OMVI_ENV_FILE="$ENV_FILE" docker compose -f "$REPO_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE" config 2>&1); then
    fail "docker compose config gagal (nilai wajib kosong / YAML salah): $(printf '%s' "$resolved" | head -n 2 | tr '\n' ' ' | cut -c1-200)"
    return 0
  fi
  ok "docker compose config valid"

  local svc ip pub exposed=0 open_all=()
  while IFS=$'\t' read -r svc ip pub _; do
    [[ -n $svc ]] || continue
    exposed=$((exposed + 1))
    case $svc in
      postgres | valkey | api | worker | poller | migrate | waha | mongodb | genieacs-nbi | genieacs-fs | cloudflared)
        fail "layanan $svc mempublikasikan port ${pub:-?} ke host: layanan ini hanya boleh dijangkau lewat jaringan Docker"
        continue
        ;;
    esac
    if [[ $ip == "-" || -z $ip || $ip == 0.0.0.0 || $ip == "::" ]]; then
      open_all+=("$svc:$pub")
    fi
  done < <(printf '%s\n' "$resolved" | compose_ports)

  if ((${#open_all[@]} > 0)); then
    local item
    for item in "${open_all[@]}"; do
      fail "port ${item#*:} (${item%%:*}) terbuka ke SEMUA antarmuka (0.0.0.0): Docker melewati ufw, isi *_BIND dengan IP LAN server atau 127.0.0.1"
    done
  else
    ok "tidak ada port yang terbuka ke semua antarmuka ($exposed port dipublikasikan, semuanya ke alamat tertentu)"
  fi

  # Bila stack sudah berjalan: bandingkan dengan yang benar-benar terbuka di host
  local running name ports
  if running=$(docker ps --filter "label=com.docker.compose.project=omvi-prod" --format '{{.Names}}|{{.Ports}}' 2>/dev/null); then
    while IFS='|' read -r name ports; do
      [[ -n $name ]] || continue
      if [[ $ports == *"0.0.0.0:"* || $ports == *":::"* ]]; then
        case $name in
          *caddy* | *genieacs-cwmp*) warning "container $name terbuka ke semua antarmuka ($ports): pastikan itu memang disengaja" ;;
          *) fail "container $name terbuka ke semua antarmuka: $ports" ;;
        esac
      fi
    done <<<"$running"
  fi
  return 0
}

# ---------------------------------------------------------------------------
# 5. Backup
# ---------------------------------------------------------------------------
check_backup() {
  section "Backup"
  local cfg=${BACKUP_ENV_FILE:-/etc/omvi/backup.env}
  if [[ ! -r $cfg ]]; then
    fail "konfigurasi backup tidak ada: $cfg (salin infra/backup/backup.env.example; lihat docs/deploy.md bagian 9)"
    return 0
  fi
  ok "konfigurasi backup ada ($cfg)"
  local mode
  mode=$(stat -c '%a' -- "$cfg" 2>/dev/null || true)
  if [[ $mode =~ ^[0-7]{3,4}$ ]] && ((8#${mode: -2} != 0)); then warning "izin $cfg $mode: berisi rahasia, jalankan chmod 600"; fi

  local repo pwfile require_mount
  repo=$(env_value "$cfg" RESTIC_REPOSITORY)
  pwfile=$(env_value "$cfg" RESTIC_PASSWORD_FILE)
  require_mount=$(env_value "$cfg" BACKUP_REQUIRE_MOUNT)
  if [[ -z $repo && -z $(env_value "$cfg" RESTIC_REPOSITORY_FILE) ]]; then
    fail "RESTIC_REPOSITORY kosong di $cfg: backup belum menuju NAS"
  else
    ok "repo restic diisi"
  fi
  if [[ -n $pwfile ]]; then
    if [[ -r $pwfile ]]; then ok "file password restic ada"; else fail "RESTIC_PASSWORD_FILE tidak ada / tidak terbaca: $pwfile"; fi
  elif [[ -z $(env_value "$cfg" RESTIC_PASSWORD) && -z $(env_value "$cfg" RESTIC_PASSWORD_COMMAND) ]]; then
    fail "password restic belum diisi (RESTIC_PASSWORD_FILE) di $cfg"
  fi
  if [[ -n $require_mount ]]; then
    if mountpoint -q -- "$require_mount" 2>/dev/null; then ok "NAS ter-mount di $require_mount"; else fail "BACKUP_REQUIRE_MOUNT=$require_mount tetapi belum ter-mount"; fi
  elif [[ $repo == /* ]]; then
    warning "repo restic berupa folder lokal ($repo) tanpa BACKUP_REQUIRE_MOUNT: bila NAS gagal ter-mount, backup menulis ke disk lokal"
  fi
  if command -v restic >/dev/null 2>&1; then ok "restic terpasang"; else fail "restic tidak terpasang"; fi

  if command -v systemctl >/dev/null 2>&1; then
    local timer
    for timer in omvi-backup.timer omvi-restore-test.timer; do
      if systemctl is-enabled --quiet "$timer" 2>/dev/null; then ok "$timer aktif"; else warning "$timer belum diaktifkan (sudo systemctl enable --now $timer)"; fi
    done
  else
    warning "systemctl tidak ada: timer backup tidak bisa diperiksa"
  fi

  # Backup terakhir (berkas status yang ditulis backup.sh)
  local status_dir
  status_dir=$(env_value "$cfg" HOST_STATUS_DIR)
  status_dir=${status_dir:-/srv/omvi/host-status}
  local file="$status_dir/backup-status.json"
  if [[ -r $file ]]; then
    local state last age_h max_h=${PREFLIGHT_MAX_BACKUP_AGE_HOURS:-36} epoch
    state=$(status_value "$file" state)
    last=$(status_value "$file" last_success_at)
    if [[ -n $last ]] && epoch=$(date -d "$last" +%s 2>/dev/null); then
      age_h=$((($(date +%s) - epoch) / 3600))
      if ((age_h > max_h)); then fail "backup sukses terakhir $age_h jam lalu (batas $max_h jam)"; else ok "backup sukses terakhir $age_h jam lalu"; fi
    else
      fail "belum pernah ada backup yang sukses (last_success_at kosong); jalankan sudo infra/backup/backup.sh"
    fi
    [[ $state == failed ]] && fail "backup terakhir GAGAL (lihat menu Status Server / journalctl -u omvi-backup)"
  else
    fail "belum ada berkas status backup ($file): backup belum pernah dijalankan"
  fi
  file="$status_dir/restore-test-status.json"
  if [[ -r $file ]]; then
    local rlast repoch
    rlast=$(status_value "$file" last_success_at)
    if [[ -n $rlast ]] && repoch=$(date -d "$rlast" +%s 2>/dev/null); then
      local rage=$((($(date +%s) - repoch) / 86400))
      if ((rage > 14)); then warning "uji restore sukses terakhir $rage hari lalu (disarankan mingguan)"; else ok "uji restore sukses terakhir $rage hari lalu"; fi
    else
      warning "uji restore belum pernah sukses (jalankan sudo infra/backup/restore-test.sh sebelum go-live)"
    fi
  else
    warning "uji restore belum pernah dijalankan (sudo infra/backup/restore-test.sh)"
  fi
  return 0
}

# ---------------------------------------------------------------------------
# Jalankan
# ---------------------------------------------------------------------------
want env && check_env
want system && check_system
want docker && check_docker
want ports && check_ports
want backup && check_backup

printf '\nRingkasan: %d OK, %d peringatan, %d gagal\n' "$N_OK" "$N_WARN" "$N_FAIL"
if ((N_FAIL > 0)); then
  printf 'Preflight GAGAL: perbaiki butir [GAGAL] sebelum go-live.\n'
  exit 1
fi
if ((STRICT == 1 && N_WARN > 0)); then
  printf 'Preflight --strict: ada peringatan, dianggap gagal.\n'
  exit 1
fi
printf 'Preflight lulus.\n'
