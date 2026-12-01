# Conspectus PostGIS image: multi-arch (arm64 + amd64).
# The upstream postgis/postgis images are amd64-only, so we add PostGIS from the
# PGDG apt repository that the official postgres image already configures.
FROM postgres:17-bookworm
ENV POSTGIS_MAJOR=3
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-17-postgis-${POSTGIS_MAJOR} \
 && rm -rf /var/lib/apt/lists/*
LABEL org.opencontainers.image.title="conspectus-postgis" \
      org.opencontainers.image.licenses="Apache-2.0" \
      io.conspectus.managed="true"
