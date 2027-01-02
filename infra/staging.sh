#!/usr/bin/env bash
# Pembungkus stack STAGING QA (infra/docker-compose.prod.yml + infra/docker-compose.staging.yml, project omvi-staging).
# Panduan: docs/staging.md
#
#   ./infra/staging.sh init          # sekali: folder /srv/omvi-staging/* dan .env.staging (rahasia acak, domain dari --domain)
#   ./infra/staging.sh reset         # HAPUS database/Valkey/simulator staging, build, jalankan, isi data sintetis
#   ./infra/staging.sh accounts      # tampilkan akun uji hasil reset terakhir (butuh root)
#   ./infra/staging.sh ps | logs -f sim | build | up -d --wait | down   # diteruskan ke docker compose
#
# Env file default: <repo>/.env.staging (ganti dengan OMVI_ENV_FILE=...). Tidak pernah menyentuh project omvi-prod.
set -Eeuo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${OMVI_ENV_FILE:-$repo_dir/.env.staging}"
base_dir="${STAGING_BASE_DIR:-/srv/omvi-staging}"
# uid/gid user aplikasi di image (infra/docker/Dockerfile)
app_uid=10001

rand_b64() { openssl rand -base64 "$1" | tr -d '\n'; }
rand_word() { openssl rand -hex "$1"; }

cmd_init() {
  local domain=""
  while [[ $# -gt 0 ]]; do
    case $1 in
      --domain) domain=$2; shift 2 ;;
      *) echo "Opsi tidak dikenal: $1" >&2; exit 2 ;;
    esac
  done
  for d in storage host-approval out; do
    install -d -m 0750 "$base_dir/$d"
  done
  # Ditulis host (root), dibaca container (uid aplikasi): sama seperti /srv/omvi/host-status
  install -d -m 0755 "$base_dir/host-status"
  chown "$app_uid:$app_uid" "$base_dir/storage" "$base_dir/host-approval" "$base_dir/out"
  chmod 0700 "$base_dir/out"
  if [[ -f $env_file ]]; then
    echo "Env file sudah ada, tidak ditimpa: $env_file"
    return
  fi
  [[ -n $domain ]] || { echo "Isi domain staging: ./infra/staging.sh init --domain <nama domain>" >&2; exit 2; }
  umask 077
  cat > "$env_file" <<EOF
# Staging QA OMVI (dibuat infra/staging.sh init). Rahasia acak khusus staging, BUKAN milik produksi.
COMPOSE_PROFILES=
OMVI_IMAGE_TAG=staging
OMVI_STORAGE_DIR=$base_dir/storage
OMVI_HOST_STATUS_DIR=$base_dir/host-status
OMVI_HOST_APPROVAL_DIR=$base_dir/host-approval
STAGING_OUT_HOST_DIR=$base_dir/out
POSTGRES_USER=omvi
POSTGRES_PASSWORD=$(rand_word 24)
POSTGRES_DB=omvi_staging
PG_SHARED_BUFFERS=256MB
PG_EFFECTIVE_CACHE_SIZE=768MB
PG_MEM_LIMIT=1g
VALKEY_PASSWORD=$(rand_word 24)
VALKEY_MAXMEMORY=192mb
BETTER_AUTH_SECRET=$(rand_b64 48)
BETTER_AUTH_URL=https://$domain
WEB_ORIGIN=https://$domain
OMVI_ENCRYPTION_KEY=$(rand_b64 32)
COMPANY_NAME=OMVI NET Staging
# Listener NPM staging: isi NPM_BIND dengan IP LAN server dan TRUSTED_PROXY dengan IP NPM (sama seperti produksi)
NPM_BIND=127.0.0.1
NPM_PORT=8091
TRUSTED_PROXY=127.0.0.1
# Akun owner staging (pemilik data seed) dan kredensial perangkat simulator
STAGING_SEED_EMAIL=owner@staging.test
STAGING_SEED_PASSWORD=$(rand_word 12)
STAGING_SIM_ROUTER_USER=omvi-erp
STAGING_SIM_ROUTER_PASSWORD=$(rand_word 12)
STAGING_SIM_OLT_USER=omvi-noc
STAGING_SIM_OLT_PASSWORD=$(rand_word 12)
STAGING_SIM_SNMP_COMMUNITY=$(rand_word 10)
STAGING_CUSTOMERS=200
# Opsional: satu password untuk SEMUA akun uji (@staging.test), ditulis langsung ke database staging sehingga
# melewati kebijakan password ERP. Kosong = password acak per akun (lihat: ./infra/staging.sh accounts).
STAGING_ACCOUNT_PASSWORD=
EOF
  chmod 0600 "$env_file"
  echo "Dibuat: $env_file (isi NPM_BIND dan TRUSTED_PROXY sebelum reset bila staging dibuka lewat NPM)"
}

compose() {
  [[ -f $env_file ]] || { echo "Env file tidak ditemukan: $env_file. Jalankan dulu: ./infra/staging.sh init --domain <domain>" >&2; exit 1; }
  OMVI_ENV_FILE="$(cd "$(dirname "$env_file")" && pwd)/$(basename "$env_file")"
  export OMVI_ENV_FILE
  if [[ -z ${OMVI_BUILD_ID:-} ]]; then
    OMVI_BUILD_ID="staging-$(git -C "$repo_dir" rev-parse --short=10 HEAD 2>/dev/null || echo lokal)"
  fi
  export OMVI_BUILD_ID
  docker compose -p omvi-staging -f "$repo_dir/infra/docker-compose.prod.yml" -f "$repo_dir/infra/docker-compose.staging.yml" --env-file "$OMVI_ENV_FILE" "$@"
}

env_value() { grep -E "^$1=" "$env_file" | head -1 | cut -d= -f2-; }

cmd_reset() {
  echo "== Menghapus stack & data staging (project omvi-staging saja) =="
  compose --profile seed down --volumes --remove-orphans
  echo "== Build image staging =="
  compose build api caddy
  echo "== Jalankan =="
  compose up -d --wait
  echo "== Seed standar (paket, template pesan, model ONT) =="
  compose exec -T api node dist/seed.mjs < /dev/null
  echo "== Akun owner staging =="
  compose exec -T api node dist/create-admin.mjs --email "$(env_value STAGING_SEED_EMAIL)" --name "Owner Staging" --password "$(env_value STAGING_SEED_PASSWORD)" < /dev/null
  echo "== Mulai ulang simulator (profil paket sudah ada di router sejak awal) =="
  compose restart sim
  compose up -d --wait sim
  echo "== Isi data sintetis =="
  compose --profile seed run --rm seed < /dev/null
  echo "== Selesai =="
  compose ps
}

case ${1:-} in
  init) shift; cmd_init "$@" ;;
  reset) shift; cmd_reset "$@" ;;
  accounts) cat "$base_dir/out/akun-staging.txt" ;;
  "") echo "Pemakaian: ./infra/staging.sh init --domain <domain> | reset | accounts | <perintah docker compose>" >&2; exit 2 ;;
  *) compose "$@" ;;
esac
