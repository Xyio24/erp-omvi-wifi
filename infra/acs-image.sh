#!/usr/bin/env bash
# Arsip image GenieACS untuk NAS (keputusan #121). Image omvi/genieacs:<versi> dibangun LOKAL dari paket npm
# resmi genieacs@<versi> (infra/docker/genieacs.Dockerfile), jadi tidak ada di registry mana pun. Arsip membuat
# server bisa dipulihkan tanpa internet dan tanpa bergantung pada npm saat server baru dipasang:
#
#   ./infra/prod.sh acs-image-archive <folder>     # docker save | gzip -> <folder>/omvi-genieacs-<versi>.tar.gz (+ .sha256)
#   ./infra/prod.sh acs-image-restore <file>       # verifikasi checksum, lalu docker load
#
# Versi dibaca dari GENIEACS_VERSION (environment, lalu .env.production, bawaan 1.2.13). TIDAK menyentuh container
# yang berjalan; hanya membaca/menulis berkas arsip dan image lokal. Panduan: docs/genieacs.md dan docs/deploy.md.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=infra/backup/lib.sh
source "$SCRIPT_DIR/backup/lib.sh"

ENV_FILE="${OMVI_ENV_FILE:-$REPO_DIR/.env.production}"
DEFAULT_VERSION=1.2.13

usage() {
  sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-2}"
}

acs_version() {
  local v=${GENIEACS_VERSION:-}
  [[ -n $v ]] || v=$(env_value "$ENV_FILE" GENIEACS_VERSION)
  v=${v:-$DEFAULT_VERSION}
  # Versi masuk ke nama berkas & nama image: hanya karakter aman
  [[ $v =~ ^[0-9][0-9A-Za-z._-]*$ ]] || die "GENIEACS_VERSION tidak valid: $v"
  printf '%s' "$v"
}

cmd_archive() {
  local dir=${1:-}
  [[ -n $dir ]] || { printf 'Pakai: acs-image-archive <folder tujuan>\n' >&2; exit 2; }
  require_cmd docker gzip sha256sum
  local version image out
  version=$(acs_version)
  image="omvi/genieacs:$version"
  docker image inspect "$image" >/dev/null 2>&1 ||
    die "image $image belum ada di server ini. Bangun dulu: ./infra/prod.sh build genieacs-cwmp"
  mkdir -p -- "$dir"
  out="$dir/omvi-genieacs-$version.tar.gz"
  ACS_TMP="$out.part"
  trap 'rm -f -- "${ACS_TMP:-}"' EXIT
  docker save "$image" | gzip -c >"$ACS_TMP"
  gzip -t -- "$ACS_TMP" || die "arsip rusak (gzip -t gagal), tidak disimpan"
  mv -- "$ACS_TMP" "$out"
  (cd -- "$dir" && sha256sum -- "omvi-genieacs-$version.tar.gz" >"omvi-genieacs-$version.tar.gz.sha256")
  trap - EXIT
  log "arsip image $image tersimpan: $out"
  log "checksum: $out.sha256 (simpan keduanya di NAS)"
}

cmd_restore() {
  local file=${1:-}
  [[ -n $file ]] || { printf 'Pakai: acs-image-restore <berkas arsip>\n' >&2; exit 2; }
  [[ -r $file ]] || die "berkas arsip tidak bisa dibaca: $file"
  require_cmd docker gzip sha256sum
  local sum="$file.sha256"
  if [[ -r $sum ]]; then
    (cd -- "$(dirname -- "$file")" && sha256sum -c -- "$(basename -- "$sum")" >/dev/null) ||
      die "checksum TIDAK cocok: arsip rusak atau diubah, jangan dipakai ($file)"
    log "checksum cocok"
  else
    warn "berkas checksum tidak ada ($sum): keutuhan arsip tidak bisa diperiksa"
  fi
  if [[ $file == *.gz ]]; then
    gzip -t -- "$file" || die "arsip rusak (gzip -t gagal): $file"
    gzip -dc -- "$file" | docker load
  else
    docker load <"$file"
  fi
  log "image dimuat. Jalankan: ./infra/prod.sh up -d (compose memakai pull_policy never untuk image ini)"
}

case ${1:-} in
  archive) shift; cmd_archive "$@" ;;
  restore) shift; cmd_restore "$@" ;;
  -h | --help | "") usage 0 ;;
  *) printf 'Perintah tidak dikenal: %s\n' "$1" >&2; usage 2 ;;
esac
