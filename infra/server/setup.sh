#!/usr/bin/env bash
# Persiapan server Ubuntu Server 26.04 LTS untuk OMVI ERP. Idempoten: aman dijalankan ulang,
# hanya mengubah yang belum sesuai. Panduan lengkap: docs/deploy.md
#
#   sudo bash infra/server/setup.sh
#   sudo DEPLOY_SSH_KEY="ssh-ed25519 AAAA... admin@laptop" SWAP_SIZE=2G bash infra/server/setup.sh
#
# Yang dilakukan:
#   - zona waktu Asia/Jakarta, sinkron jam dengan chrony
#   - unattended-upgrades (update keamanan otomatis, TANPA reboot otomatis kecuali AUTO_REBOOT=1)
#   - ufw: tolak semua koneksi masuk kecuali SSH (+ 80/443 bila OPEN_HTTP=1)
#   - fail2ban untuk sshd
#   - Docker Engine + compose plugin dari repo resmi Docker
#   - user deploy (anggota grup docker), folder data /srv/omvi & /opt/omvi
#   - swap opsional, sysctl dasar, batas ukuran journal
#
# Variabel (semua opsional):
#   DEPLOY_USER=omvi        user untuk deploy & menjalankan docker compose
#   DEPLOY_SSH_KEY=         public key SSH yang ditambahkan ke user deploy
#   SSH_PORT=22             port SSH yang diizinkan ufw (port sshd sendiri tidak diubah)
#   OPEN_HTTP=0             1 = izinkan 80/443 di ufw (hanya bila Caddy melayani langsung dari
#                           internet/LAN; untuk Cloudflare Tunnel biarkan 0)
#   SWAP_SIZE=              mis. 2G untuk membuat /swapfile; kosong = tidak membuat swap
#   SSH_HARDEN=0            1 = matikan login SSH dengan password & login root
#                           (WAJIB sudah bisa login dengan key, kalau tidak Anda terkunci)
#   AUTO_REBOOT=0           1 = unattended-upgrades boleh reboot otomatis pukul 03:30 bila perlu
#   OMVI_DATA_DIR=/srv/omvi folder data (upload & staging backup)
#   OMVI_APP_DIR=/opt/omvi  folder clone repo
#   DOCKER_APT_SUITE=       codename repo Docker bila rilis Ubuntu ini belum didukung (mis. noble)
set -Eeuo pipefail
umask 022

DEPLOY_USER="${DEPLOY_USER:-omvi}"
DEPLOY_SSH_KEY="${DEPLOY_SSH_KEY:-}"
SSH_PORT="${SSH_PORT:-22}"
OPEN_HTTP="${OPEN_HTTP:-0}"
SWAP_SIZE="${SWAP_SIZE:-}"
SSH_HARDEN="${SSH_HARDEN:-0}"
AUTO_REBOOT="${AUTO_REBOOT:-0}"
OMVI_DATA_DIR="${OMVI_DATA_DIR:-/srv/omvi}"
OMVI_APP_DIR="${OMVI_APP_DIR:-/opt/omvi}"
# uid/gid user "omvi" di dalam image api (infra/docker/Dockerfile): pemilik folder storage
APP_UID=10001

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

log() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '    PERINGATAN: %s\n' "$*" >&2; }
die() {
  printf 'GAGAL: %s\n' "$*" >&2
  exit 1
}
trap 'printf "GAGAL di baris %s\n" "$LINENO" >&2' ERR

# Tulis isi stdin ke file bila berbeda. Status 0 = file berubah, 1 = sudah sama.
install_content() {
  local dest=$1 mode=$2 tmp
  tmp="$(mktemp)"
  cat >"$tmp"
  if [[ -f $dest ]] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
  install -D -m "$mode" "$tmp" "$dest"
  rm -f "$tmp"
  info "ditulis: $dest"
  return 0
}

apt_install() {
  apt-get install -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@" >/dev/null
}

# --- Pemeriksaan awal --------------------------------------------------------
[[ $EUID -eq 0 ]] || die "jalankan sebagai root (sudo bash $0)"
[[ -r /etc/os-release ]] || die "/etc/os-release tidak ada"
# shellcheck source=/dev/null
. /etc/os-release
[[ ${ID:-} == ubuntu ]] || die "skrip ini untuk Ubuntu Server (terdeteksi: ${ID:-?})"
[[ ${VERSION_ID:-} == "26.04" ]] || warn "dirancang untuk Ubuntu 26.04 LTS, terdeteksi ${VERSION_ID:-?}"
[[ $DEPLOY_USER =~ ^[a-z_][a-z0-9_-]*$ ]] || die "DEPLOY_USER tidak valid: $DEPLOY_USER"
[[ $SSH_PORT =~ ^[0-9]+$ ]] || die "SSH_PORT harus angka"
[[ -z $SWAP_SIZE || $SWAP_SIZE =~ ^[0-9]+[MG]$ ]] || die "SWAP_SIZE harus seperti 2G atau 512M"

# --- Paket dasar ---------------------------------------------------------------
log "Paket dasar"
apt-get update -q >/dev/null
apt_install ca-certificates curl gnupg chrony unattended-upgrades ufw fail2ban python3-systemd \
  git openssl restic rclone

# --- Waktu ------------------------------------------------------------------------
log "Zona waktu & sinkronisasi jam"
if [[ "$(timedatectl show -p Timezone --value)" != "Asia/Jakarta" ]]; then
  timedatectl set-timezone Asia/Jakarta
  info "zona waktu -> Asia/Jakarta"
fi
if install_content /etc/chrony/sources.d/omvi.sources 0644 <<'EOF'; then
# OMVI: server NTP Indonesia sebagai tambahan pool bawaan Ubuntu
pool id.pool.ntp.org iburst maxsources 2
EOF
  chronyc reload sources >/dev/null 2>&1 || true
fi
systemctl enable --now chrony >/dev/null 2>&1 || systemctl enable --now chronyd >/dev/null
info "$(timedatectl show -p Timezone --value), NTP sinkron: $(timedatectl show -p NTPSynchronized --value)"

# --- Update keamanan otomatis -------------------------------------------------------
log "unattended-upgrades"
install_content /etc/apt/apt.conf.d/20auto-upgrades 0644 <<'EOF' || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
reboot_flag=false
[[ $AUTO_REBOOT == 1 ]] && reboot_flag=true
# Hanya origin keamanan Ubuntu (bawaan); paket Docker TIDAK ikut diupgrade otomatis
install_content /etc/apt/apt.conf.d/52omvi-unattended-upgrades 0644 <<EOF || true
// OMVI ERP (infra/server/setup.sh)
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "$reboot_flag";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
EOF
systemctl enable --now unattended-upgrades >/dev/null

# --- Docker Engine (repo resmi) -----------------------------------------------------
log "Docker Engine"
suite="${DOCKER_APT_SUITE:-${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}}"
[[ -n $suite ]] || die "codename Ubuntu tidak terdeteksi; isi DOCKER_APT_SUITE"
if ! curl -fsSI "https://download.docker.com/linux/ubuntu/dists/$suite/Release" >/dev/null; then
  die "repo Docker belum menyediakan '$suite'. Jalankan ulang dengan DOCKER_APT_SUITE=<codename LTS sebelumnya>"
fi
for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
  if dpkg -s "$pkg" >/dev/null 2>&1; then
    info "hapus paket bentrok: $pkg"
    apt-get remove -y -q "$pkg" >/dev/null
  fi
done
install -d -m 0755 /etc/apt/keyrings
key_tmp="$(mktemp)"
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$key_tmp"
install_content /etc/apt/keyrings/docker.asc 0644 <"$key_tmp" || true
rm -f "$key_tmp"
if install_content /etc/apt/sources.list.d/docker.sources 0644 <<EOF; then
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $suite
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update -q >/dev/null
fi
apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Rotasi log default untuk semua container & live-restore (container tetap jalan saat dockerd
# di-restart/upgrade). Hanya ditulis bila belum ada, supaya tidak menimpa konfigurasi lain.
daemon_json=/etc/docker/daemon.json
if [[ ! -f $daemon_json ]]; then
  install_content "$daemon_json" 0644 <<'EOF' || true
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "live-restore": true
}
EOF
  systemctl restart docker
elif ! grep -q '"live-restore"' "$daemon_json"; then
  warn "$daemon_json sudah ada & tidak diubah; pertimbangkan menambah log-opts & live-restore"
fi
systemctl enable --now docker containerd >/dev/null
info "$(docker --version), $(docker compose version)"

# --- User deploy & folder -------------------------------------------------------------
log "User deploy '$DEPLOY_USER' & folder"
if ! id -u "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
  info "user dibuat (tanpa password; login dengan SSH key)"
fi
# Anggota grup docker setara root di server ini: hanya untuk admin tepercaya
if [[ " $(id -nG "$DEPLOY_USER") " != *" docker "* ]]; then
  usermod -aG docker "$DEPLOY_USER"
  info "$DEPLOY_USER ditambahkan ke grup docker"
fi
deploy_home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
if [[ -n $DEPLOY_SSH_KEY ]]; then
  [[ $DEPLOY_SSH_KEY =~ ^(ssh-|ecdsa-|sk-) ]] || die "DEPLOY_SSH_KEY bukan public key SSH"
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$deploy_home/.ssh"
  auth_keys="$deploy_home/.ssh/authorized_keys"
  touch "$auth_keys"
  if ! grep -qxF "$DEPLOY_SSH_KEY" "$auth_keys"; then
    printf '%s\n' "$DEPLOY_SSH_KEY" >>"$auth_keys"
    info "public key ditambahkan ke $auth_keys"
  fi
  chown "$DEPLOY_USER:$DEPLOY_USER" "$auth_keys"
  chmod 600 "$auth_keys"
fi

install -d -m 0755 "$OMVI_DATA_DIR"
install -d -m 0750 -o "$APP_UID" -g "$APP_UID" "$OMVI_DATA_DIR/storage"
install -d -m 0700 "$OMVI_DATA_DIR/backups"
install -d -m 0700 /etc/omvi
if [[ ! -d $OMVI_APP_DIR ]]; then
  install -d -m 0750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$OMVI_APP_DIR"
fi
info "data: $OMVI_DATA_DIR (storage milik uid $APP_UID), aplikasi: $OMVI_APP_DIR, konfigurasi backup: /etc/omvi"

# --- Firewall ---------------------------------------------------------------------------
log "Firewall (ufw)"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw limit "$SSH_PORT/tcp" comment "SSH" >/dev/null
if [[ $OPEN_HTTP == 1 ]]; then
  ufw allow 80/tcp comment "HTTP (Caddy)" >/dev/null
  ufw allow 443/tcp comment "HTTPS (Caddy)" >/dev/null
  ufw allow 443/udp comment "HTTP/3 (Caddy)" >/dev/null
fi
ufw --force enable >/dev/null
info "aktif. Catatan: port yang dipublikasikan Docker melewati ufw; lihat CADDY_BIND di .env.production"

# --- fail2ban ----------------------------------------------------------------------------
log "fail2ban (sshd)"
if install_content /etc/fail2ban/jail.d/omvi-sshd.local 0644 <<EOF; then
# OMVI ERP (infra/server/setup.sh)
[sshd]
enabled = true
backend = systemd
port = $SSH_PORT
maxretry = 5
findtime = 10m
bantime = 1h
bantime.increment = true
EOF
  systemctl restart fail2ban
fi
systemctl enable --now fail2ban >/dev/null
fail2ban-client status sshd >/dev/null 2>&1 || warn "jail sshd belum aktif; cek: fail2ban-client status sshd"

# --- sysctl -------------------------------------------------------------------------------
log "sysctl"
if install_content /etc/sysctl.d/90-omvi.conf 0644 <<'EOF'; then
# OMVI ERP (infra/server/setup.sh)
# Valkey: snapshot/rewrite AOF di background butuh overcommit
vm.overcommit_memory = 1
vm.swappiness = 10
net.core.somaxconn = 4096
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
# ip_forward sengaja tidak diubah: dibutuhkan Docker
EOF
  sysctl --system >/dev/null
fi

# --- journald -------------------------------------------------------------------------------
if install_content /etc/systemd/journald.conf.d/90-omvi.conf 0644 <<'EOF'; then
[Journal]
SystemMaxUse=1G
EOF
  systemctl restart systemd-journald
fi

# --- Swap (opsional) -------------------------------------------------------------------------
if [[ -n $SWAP_SIZE ]]; then
  log "Swap $SWAP_SIZE"
  if [[ -n "$(swapon --show=NAME --noheadings)" ]]; then
    info "swap sudah aktif, dilewati"
  else
    if [[ ! -f /swapfile ]]; then
      fallocate -l "$SWAP_SIZE" /swapfile
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null
    fi
    swapon /swapfile
    grep -qE '^/swapfile[[:space:]]' /etc/fstab || printf '/swapfile none swap sw 0 0\n' >>/etc/fstab
    info "swap aktif: $(swapon --show=SIZE --noheadings | head -n 1)"
  fi
fi

# --- SSH hardening (opsional) -------------------------------------------------------------------
if [[ $SSH_HARDEN == 1 ]]; then
  log "SSH hardening"
  [[ -s "$deploy_home/.ssh/authorized_keys" ]] ||
    die "user $DEPLOY_USER belum punya authorized_keys; isi DEPLOY_SSH_KEY dulu agar tidak terkunci"
  if install_content /etc/ssh/sshd_config.d/90-omvi.conf 0644 <<'EOF'; then
# OMVI ERP (infra/server/setup.sh): login hanya dengan SSH key
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
    sshd -t
    systemctl reload ssh 2>/dev/null || systemctl reload sshd
  fi
fi

log "Selesai"
cat <<EOF
    Langkah berikutnya (docs/deploy.md):
      1. Login sebagai $DEPLOY_USER, clone repo ke $OMVI_APP_DIR
      2. cp .env.production.example .env.production && chmod 600 .env.production, lalu isi
      3. ./infra/prod.sh build && ./infra/prod.sh up -d
      4. Backup: /etc/omvi/backup.env + unit systemd di infra/backup/systemd
EOF
