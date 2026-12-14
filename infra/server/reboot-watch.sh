#!/usr/bin/env bash
# Pemantau reboot OMVI ERP di HOST (root, dijalankan tiap 5 menit oleh omvi-reboot-watch.timer):
#   sudo /opt/omvi/infra/server/reboot-watch.sh
#
# Tujuan: update kernel/keamanan dari unattended-upgrades tidak pernah me-reboot server sendiri.
# Alurnya (docs/deploy.md bagian 10):
#   1. /var/run/reboot-required muncul -> status "pending" ditulis ke <HOST_STATUS_DIR>/reboot-status.json.
#      Aplikasi membacanya (read-only), menampilkan banner "Server perlu reboot" ke NOC/owner/
#      super admin dan mengantrekan pesan WhatsApp ke grup NOC.
#   2. Pengguna NOC menekan "Setujui reboot malam ini" di aplikasi. Aplikasi menulis
#      <HOST_APPROVAL_DIR>/reboot-approval.txt (format baris ketat, lihat read_approval).
#   3. Skrip ini memvalidasi persetujuan (request_id cocok dengan permintaan saat ini, umur maks
#      APPROVAL_MAX_AGE_HOURS, bukan symlink, bukan isi aneh), lalu me-reboot server pada jendela
#      pemeliharaan berikutnya (default mulai 02:30 WIB, selama 150 menit) dan hanya bila backup
#      malam itu tidak sedang berjalan.
#
# Keamanan: container API TIDAK bisa menjalankan perintah di host. Satu-satunya masukan dari
# container adalah berkas persetujuan itu; isinya TIDAK PERNAH dieksekusi atau di-source, hanya
# dicocokkan dengan regex ketat. Persetujuan hanya sah untuk request_id yang dibuat skrip ini pada
# boot yang sama (tidak bisa dipakai ulang atau disiapkan sebelumnya).
#
# Konfigurasi opsional di HOST_ENV_FILE (default /etc/omvi/host.env, contoh: host.env.example).
set -Eeuo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/../backup/lib.sh"
OMVI_LOG_TAG=omvi-reboot-watch

HOST_ENV_FILE="${HOST_ENV_FILE:-/etc/omvi/host.env}"
[[ -r $HOST_ENV_FILE ]] && load_env_file "$HOST_ENV_FILE"

HOST_STATUS_DIR="${HOST_STATUS_DIR:-/srv/omvi/host-status}"
HOST_APPROVAL_DIR="${HOST_APPROVAL_DIR:-/srv/omvi/host-approval}"
REBOOT_STATE_DIR="${REBOOT_STATE_DIR:-/var/lib/omvi}"
REBOOT_REQUIRED_FILE="${REBOOT_REQUIRED_FILE:-/var/run/reboot-required}"
REBOOT_PKGS_FILE="${REBOOT_PKGS_FILE:-$REBOOT_REQUIRED_FILE.pkgs}"
BOOT_ID_FILE="${BOOT_ID_FILE:-/proc/sys/kernel/random/boot_id}"
REBOOT_WINDOW_START="${REBOOT_WINDOW_START:-02:30}"
REBOOT_WINDOW_MINUTES="${REBOOT_WINDOW_MINUTES:-150}"
APPROVAL_MAX_AGE_HOURS="${APPROVAL_MAX_AGE_HOURS:-48}"
# Unit yang tidak boleh terputus oleh reboot (reboot ditunda sampai tidak aktif)
REBOOT_BLOCKING_UNITS="${REBOOT_BLOCKING_UNITS:-omvi-backup.service omvi-restore-test.service}"
REBOOT_COMMAND="${REBOOT_COMMAND:-systemctl reboot}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"

APPROVAL_FILE="$HOST_APPROVAL_DIR/reboot-approval.txt"
STATE_FILE="$REBOOT_STATE_DIR/reboot-request.state"
STATUS_FILE=reboot-status.json

# --- Validasi konfigurasi -----------------------------------------------------------------------
hm_to_min() {
  [[ $1 =~ ^([01][0-9]|2[0-3]):([0-5][0-9])$ ]] || return 1
  echo $((10#${BASH_REMATCH[1]} * 60 + 10#${BASH_REMATCH[2]}))
}
window_start_min=$(hm_to_min "$REBOOT_WINDOW_START") || die "REBOOT_WINDOW_START harus HH:MM (24 jam), isinya: $REBOOT_WINDOW_START"
[[ $REBOOT_WINDOW_MINUTES =~ ^[0-9]{1,3}$ && $REBOOT_WINDOW_MINUTES -ge 1 && $REBOOT_WINDOW_MINUTES -le 720 ]] ||
  die "REBOOT_WINDOW_MINUTES harus 1-720"
[[ $APPROVAL_MAX_AGE_HOURS =~ ^[0-9]{1,3}$ && $APPROVAL_MAX_AGE_HOURS -ge 1 ]] || die "APPROVAL_MAX_AGE_HOURS harus angka >= 1"

now_epoch="${REBOOT_NOW_EPOCH:-$(date +%s)}"
[[ $now_epoch =~ ^[0-9]{9,11}$ ]] || die "REBOOT_NOW_EPOCH tidak valid"

iso_from_epoch() { date -d "@$1" --iso-8601=seconds 2>/dev/null || true; }

boot_id=$(tr -d '\n' <"$BOOT_ID_FILE" 2>/dev/null || true)
[[ $boot_id =~ ^[0-9a-fA-F-]{8,64}$ ]] || die "boot id tidak terbaca ($BOOT_ID_FILE)"

kernel="${REBOOT_KERNEL_RELEASE:-$(uname -r)}"

# Tulis status reboot untuk aplikasi (nilai selalu dibersihkan write_status_json)
write_reboot_status() {
  local state=$1 request_id=${2:-} requested_epoch=${3:-} packages=${4:-} approved_by=${5:-} approved_epoch=${6:-} blocked=${7:-}
  local requested_at="" approved_at=""
  [[ $requested_epoch =~ ^[0-9]+$ ]] && requested_at=$(iso_from_epoch "$requested_epoch")
  [[ $approved_epoch =~ ^[0-9]+$ ]] && approved_at=$(iso_from_epoch "$approved_epoch")
  write_status_json "$STATUS_FILE" "s:state=$state" "s:request_id=$request_id" "s:requested_at=$requested_at" \
    "s:kernel_running=$kernel" "s:packages=$packages" "s:approved_by=$approved_by" "s:approved_at=$approved_at" \
    "s:window_start=$REBOOT_WINDOW_START" "n:window_minutes=$REBOOT_WINDOW_MINUTES" "s:blocked_by=$blocked"
}

# --- Tidak ada reboot yang tertunda ------------------------------------------------------------------
if [[ ! -e $REBOOT_REQUIRED_FILE ]]; then
  rm -f -- "$STATE_FILE" "$APPROVAL_FILE"
  write_reboot_status none
  exit 0
fi

# --- Permintaan reboot saat ini (satu per boot) --------------------------------------------------------
request_id="" requested_epoch=""
if [[ -f $STATE_FILE && ! -L $STATE_FILE ]]; then
  state_boot="" state_id="" state_epoch=""
  while IFS= read -r line || [[ -n $line ]]; do
    case $line in
      boot_id=*) state_boot=${line#boot_id=} ;;
      request_id=*) state_id=${line#request_id=} ;;
      requested_epoch=*) state_epoch=${line#requested_epoch=} ;;
    esac
  done <"$STATE_FILE"
  if [[ $state_boot == "$boot_id" && $state_id =~ ^[0-9a-f]{16}$ && $state_epoch =~ ^[0-9]{9,11}$ ]]; then
    request_id=$state_id
    requested_epoch=$state_epoch
  fi
fi
if [[ -z $request_id ]]; then
  request_id=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
  requested_epoch=$now_epoch
  install -d -m 0755 -- "$REBOOT_STATE_DIR"
  printf 'boot_id=%s\nrequest_id=%s\nrequested_epoch=%s\n' "$boot_id" "$request_id" "$requested_epoch" >"$STATE_FILE"
  # Persetujuan lama (permintaan sebelumnya) tidak berlaku untuk permintaan baru
  rm -f -- "$APPROVAL_FILE"
  log "Permintaan reboot baru $request_id (kernel berjalan: $kernel)"
fi

# Daftar paket pemicu (maks 10, dibersihkan)
packages=""
if [[ -r $REBOOT_PKGS_FILE ]]; then
  packages=$(head -n 10 "$REBOOT_PKGS_FILE" | sort -u | paste -sd, - | sed 's/,/, /g' || true)
fi

# --- Persetujuan dari NOC ----------------------------------------------------------------------------------
# Format (SEMUA baris wajib, urutan bebas setelah baris pertama, tidak boleh ada baris lain):
#   omvi-reboot-approval v1
#   request_id=<16 hex>
#   approved_epoch=<detik sejak epoch>
#   approved_by=<huruf, angka, spasi, titik, garis bawah, minus; maks 40>
APPROVED_BY="" APPROVED_EPOCH=""
read_approval() {
  [[ -f $APPROVAL_FILE && ! -L $APPROVAL_FILE ]] || return 1
  local content line first=1 seen_id="" seen_epoch="" seen_by=""
  # Regex di variabel: spasi di dalam [...] tidak boleh di-escape (backslash ikut dianggap karakter sah)
  local re_id='^request_id=([0-9a-f]{16})$'
  local re_epoch='^approved_epoch=([0-9]{9,11})$'
  local re_by='^approved_by=([A-Za-z0-9._ -]{1,40})$'
  # Dibaca sekali (maks 513 byte) lalu diperiksa dari memori: file bisa berubah di tengah jalan
  content=$(head -c 513 -- "$APPROVAL_FILE" 2>/dev/null) || return 1
  ((${#content} > 0 && ${#content} <= 512)) || {
    warn "berkas persetujuan kosong atau terlalu besar, diabaikan"
    return 1
  }
  while IFS= read -r line || [[ -n $line ]]; do
    if ((first)); then
      [[ $line == "omvi-reboot-approval v1" ]] || return 1
      first=0
    elif [[ $line =~ $re_id ]]; then
      [[ -z $seen_id ]] || return 1
      seen_id=${BASH_REMATCH[1]}
    elif [[ $line =~ $re_epoch ]]; then
      [[ -z $seen_epoch ]] || return 1
      seen_epoch=${BASH_REMATCH[1]}
    elif [[ $line =~ $re_by ]]; then
      [[ -z $seen_by ]] || return 1
      seen_by=${BASH_REMATCH[1]}
    else
      return 1
    fi
  done <<<"$content"
  [[ -n $seen_id && -n $seen_epoch && -n $seen_by ]] || return 1
  [[ $seen_id == "$request_id" ]] || {
    log "persetujuan untuk permintaan lain ($seen_id), diabaikan"
    return 1
  }
  # Tidak boleh dari masa depan (toleransi jam 5 menit) dan tidak boleh kedaluwarsa
  ((seen_epoch <= now_epoch + 300)) || return 1
  ((now_epoch - seen_epoch <= APPROVAL_MAX_AGE_HOURS * 3600)) || {
    log "persetujuan kedaluwarsa, diabaikan"
    return 1
  }
  APPROVED_BY=$seen_by
  APPROVED_EPOCH=$seen_epoch
}

in_window() {
  local hhmm now_min delta
  hhmm="${REBOOT_NOW_HHMM:-$(TZ=Asia/Jakarta date +%H:%M)}"
  now_min=$(hm_to_min "$hhmm") || die "jam sekarang tidak valid: $hhmm"
  delta=$(((now_min - window_start_min + 1440) % 1440))
  ((delta < REBOOT_WINDOW_MINUTES))
}

blocking_unit() {
  local unit
  for unit in $REBOOT_BLOCKING_UNITS; do
    if "$SYSTEMCTL" is-active --quiet "$unit" 2>/dev/null; then
      printf '%s' "${unit%.service}"
      return 0
    fi
  done
  return 1
}

if ! read_approval; then
  write_reboot_status pending "$request_id" "$requested_epoch" "$packages"
  exit 0
fi

if ! in_window; then
  write_reboot_status approved "$request_id" "$requested_epoch" "$packages" "$APPROVED_BY" "$APPROVED_EPOCH"
  exit 0
fi

if blocked=$(blocking_unit); then
  log "Reboot ditunda: $blocked sedang berjalan"
  write_reboot_status approved "$request_id" "$requested_epoch" "$packages" "$APPROVED_BY" "$APPROVED_EPOCH" "$blocked"
  exit 0
fi

log "Reboot disetujui oleh '$APPROVED_BY', dijalankan sekarang (jendela $REBOOT_WINDOW_START + $REBOOT_WINDOW_MINUTES menit)"
write_reboot_status rebooting "$request_id" "$requested_epoch" "$packages" "$APPROVED_BY" "$APPROVED_EPOCH"
# Persetujuan sekali pakai
rm -f -- "$APPROVAL_FILE"
sync
read -r -a reboot_cmd <<<"$REBOOT_COMMAND"
"${reboot_cmd[@]}"
