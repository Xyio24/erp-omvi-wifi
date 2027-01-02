# syntax=docker/dockerfile:1
#
# Image produksi OMVI ERP (multi-stage). Build dari ROOT repo, biasanya lewat compose:
#   ./infra/prod.sh build
# atau manual:
#   docker build -f infra/docker/Dockerfile --target api -t omvi-api .
#   docker build -f infra/docker/Dockerfile --target web -t omvi-web .
#
# Target:
#   api  Node 24 slim + bundle app server (apps/*/dist). Satu image untuk API, migrasi DB, dan
#        nanti worker/poller: prosesnya dipilih lewat command (lihat docs/deploy.md).
#   web  Caddy + hasil build web (SPA) + reverse proxy /api ke container api.
#
# Image runtime tidak membawa node_modules maupun pnpm: semua dependensi produksi sudah dibundel
# oleh tools/bundle.mjs, jadi dev dependency otomatis tidak ikut.

ARG NODE_IMAGE=node:24-slim
ARG CADDY_IMAGE=caddy:2-alpine

# -----------------------------------------------------------------------------
# base: Node + pnpm versi packageManager (lewat corepack)
FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=true
WORKDIR /repo
COPY package.json ./
RUN corepack enable && corepack install

# manifests: hanya package.json, lockfile & workspace. Layer install di bawah tidak dibuat ulang
# saat kode sumber berubah, dan app baru di apps/* otomatis ikut tanpa mengubah Dockerfile.
FROM base AS manifests
COPY . .
RUN find . -type f ! -name package.json ! -name pnpm-lock.yaml ! -name pnpm-workspace.yaml -delete \
 && find . -mindepth 1 -type d -empty -delete

# deps: install persis sesuai lockfile (gagal bila lockfile tidak sinkron)
FROM base AS deps
COPY --from=manifests /repo/ ./
RUN --mount=type=cache,id=omvi-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# build-server: bundel semua app server (apps/* selain web) yang punya skrip "build",
# lalu kumpulkan apps/<nama>/dist ke /out untuk image runtime.
FROM deps AS build-server
COPY . .
RUN pnpm --filter "./apps/*" --filter "!@omvi/web" run build \
 && for dir in apps/*/; do \
      name="$(basename "$dir")"; \
      if [ "$name" != web ] && [ -d "$dir/dist" ]; then \
        mkdir -p "/out/apps/$name" && cp -r "$dir/dist" "/out/apps/$name/dist"; \
      fi; \
    done \
 && test -f /out/apps/api/dist/index.mjs

# build-web: build SPA. VITE_* dibakukan ke JavaScript yang bisa dibaca publik: JANGAN isi rahasia.
FROM deps AS build-web
ARG VITE_MAP_CENTER=""
ARG VITE_MAP_STYLE_URL=""
# ID build di kaki menu ("Versi <id>"); konteks build tanpa .git, jadi diisi infra/prod.sh dari hash commit
ARG OMVI_BUILD_ID=""
# Label lingkungan non-produksi ("Staging QA") untuk penanda di pojok layar; kosong di produksi
ARG VITE_ENV_LABEL=""
ENV VITE_MAP_CENTER=${VITE_MAP_CENTER} \
    VITE_MAP_STYLE_URL=${VITE_MAP_STYLE_URL} \
    OMVI_BUILD_ID=${OMVI_BUILD_ID} \
    VITE_ENV_LABEL=${VITE_ENV_LABEL}
COPY . .
RUN pnpm --filter @omvi/web build

# -----------------------------------------------------------------------------
# api: runtime API / worker / migrasi
FROM ${NODE_IMAGE} AS api
LABEL org.opencontainers.image.title="OMVI ERP API" \
      org.opencontainers.image.description="API, worker & migrasi database OMVI ERP" \
      org.opencontainers.image.source="https://github.com/Xyio24/erp-omvi-wifi" \
      org.opencontainers.image.licenses="MIT"
# tini sebagai PID 1: meneruskan SIGTERM ke node & membereskan proses zombie
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*
# User non-root dengan uid/gid tetap (izin volume storage konsisten antar rebuild)
RUN groupadd --system --gid 10001 omvi \
 && useradd --system --uid 10001 --gid omvi --home-dir /app --no-create-home --shell /usr/sbin/nologin omvi
WORKDIR /app
# Kode milik root & read-only bagi user aplikasi; hanya storage yang bisa ditulis
COPY --from=build-server /out/ /app/
RUN install -d -o omvi -g omvi -m 0750 /app/storage
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3100 \
    STORAGE_DIR=/app/storage \
    TZ=Asia/Jakarta \
    NODE_OPTIONS=--enable-source-maps
USER omvi
WORKDIR /app/apps/api
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/app/apps/api/dist/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.mjs"]

# -----------------------------------------------------------------------------
# web: Caddy + SPA. Konfigurasi di infra/caddy/Caddyfile.
FROM ${CADDY_IMAGE} AS web
LABEL org.opencontainers.image.title="OMVI ERP Web" \
      org.opencontainers.image.description="Caddy: web OMVI ERP (SPA) + reverse proxy /api" \
      org.opencontainers.image.source="https://github.com/Xyio24/erp-omvi-wifi" \
      org.opencontainers.image.licenses="MIT"
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build-web /repo/apps/web/dist /srv
# Validasi saat build: Caddyfile rusak = build gagal, bukan container gagal start di server
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
 && addgroup -S -g 10002 caddy \
 && adduser -S -D -H -u 10002 -G caddy -s /sbin/nologin caddy \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R caddy:caddy /data /config
USER caddy
EXPOSE 80 443 443/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:2080/healthz"]
