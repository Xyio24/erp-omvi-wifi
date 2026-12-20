# GenieACS (ACS TR-069) untuk ONT: dipasang dari paket npm resmi "genieacs" dengan versi yang DIKUNCI.
# Dipakai profile compose "acs" (infra/docker-compose.prod.yml); tidak ikut build api/web.
# Satu image, empat perintah: genieacs-cwmp, genieacs-nbi, genieacs-fs, genieacs-ui (masing-masing service sendiri).
FROM node:25-bookworm-slim

# Naikkan versi hanya setelah dicoba di ONT nyata (lihat docs/genieacs.md)
ARG GENIEACS_VERSION=1.2.13
RUN npm install --global --omit=dev --no-audit --no-fund "genieacs@${GENIEACS_VERSION}" \
 && npm cache clean --force \
 && mkdir -p /opt/genieacs/ext /opt/genieacs/logs \
 && chown -R node:node /opt/genieacs

USER node
WORKDIR /opt/genieacs
ENV GENIEACS_EXT_DIR=/opt/genieacs/ext
