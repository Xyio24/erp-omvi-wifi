#!/usr/bin/env bash
# Pembungkus `docker compose` untuk stack produksi OMVI ERP (infra/docker-compose.prod.yml).
# Memastikan env file & file compose yang dipakai selalu sama, dari folder mana pun dijalankan.
#
#   ./infra/prod.sh build                 # build image api & web
#   ./infra/prod.sh up -d                 # migrasi DB lalu jalankan semua service
#   ./infra/prod.sh ps
#   ./infra/prod.sh logs -f --tail 100 api
#   ./infra/prod.sh exec api node dist/create-admin.mjs --email pemilik@example.com --name "Nama Pemilik"
#   ./infra/prod.sh preflight             # pemeriksaan kesiapan produksi (tidak destruktif), lihat infra/preflight.sh
#   ./infra/prod.sh acs-image-archive <folder>   # arsipkan image GenieACS lokal ke NAS (docker save), lihat infra/acs-image.sh
#   ./infra/prod.sh acs-image-restore <berkas>   # muat kembali arsip itu (docker load)
#
# Env file default: <repo>/.env.production. Ganti dengan OMVI_ENV_FILE=/path/ke/file.
set -Eeuo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${OMVI_ENV_FILE:-$repo_dir/.env.production}"

# Pemeriksaan kesiapan produksi: skrip sendiri (membaca env file, bukan menjalankan compose)
if [[ ${1:-} == preflight ]]; then
  shift
  exec bash "$repo_dir/infra/preflight.sh" "$@"
fi

# Arsip/pemulihan image GenieACS (dibangun lokal, jadi tidak ada di registry): skrip sendiri, tanpa compose
if [[ ${1:-} == acs-image-archive || ${1:-} == acs-image-restore ]]; then
  sub=${1#acs-image-}
  shift
  exec bash "$repo_dir/infra/acs-image.sh" "$sub" "$@"
fi

if [[ ! -f $env_file ]]; then
  echo "Env file tidak ditemukan: $env_file" >&2
  echo "Salin dulu: cp .env.production.example .env.production && chmod 600 .env.production" >&2
  exit 1
fi

# Dipakai compose untuk env_file service app (path absolut, lepas dari folder kerja)
OMVI_ENV_FILE="$(cd "$(dirname "$env_file")" && pwd)/$(basename "$env_file")"
export OMVI_ENV_FILE

# ID build yang tampil di kaki menu web ("Versi <id>"). Konteks build Docker tidak memuat .git, jadi hash
# commit diambil di sini. Bisa ditimpa dengan OMVI_BUILD_ID=... ; tanpa git, web menampilkan "Versi lokal".
if [[ -z ${OMVI_BUILD_ID:-} ]]; then
  OMVI_BUILD_ID="$(git -C "$repo_dir" rev-parse --short=10 HEAD 2>/dev/null || true)"
fi
export OMVI_BUILD_ID

exec docker compose -f "$repo_dir/infra/docker-compose.prod.yml" --env-file "$OMVI_ENV_FILE" "$@"
