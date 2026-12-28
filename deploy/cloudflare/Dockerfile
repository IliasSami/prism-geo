# syntax=docker/dockerfile:1.7
# PrismGEO for Cloudflare Containers: the app without browsers (every engine is asked through a key
# or data provider) plus Litestream, which copies the databases to R2 as they change.
# Build from the repository root: docker build -f deploy/cloudflare/Dockerfile .
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV CI=true NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm install -g pnpm@10.34.9
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/crawler/package.json packages/crawler/
COPY packages/db/package.json packages/db/
COPY packages/mcp/package.json packages/mcp/
RUN pnpm install --frozen-lockfile
COPY . .
RUN PRISMGEO_DB_PATH=/tmp/build.db pnpm --filter @prismgeo/web build \
 && rm -rf apps/web/.next/cache /tmp/build.db* \
 && mkdir /out && tar --exclude=node_modules -cf - . | tar -xf - -C /out

FROM ${NODE_IMAGE} AS litestream
ARG LITESTREAM_VERSION=0.5.21
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN case "$(dpkg --print-architecture)" in \
      amd64) f=x86_64; sum=c6bf22d41d4d33a1b7bdcab72babba74f412d20b3404ac4079dd32902c914cb6 ;; \
      arm64) f=arm64; sum=9633042e7586712b44412c8e4326175cb27ffd23f44696a2cea82100685be066 ;; \
      *) echo "unsupported processor"; exit 1 ;; esac \
 && curl -fsSL -o /tmp/l.tgz "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-${f}.tar.gz" \
 && echo "$sum  /tmp/l.tgz" | sha256sum -c - && tar -xzf /tmp/l.tgz -C /usr/local/bin litestream

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production CI=true NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PRISMGEO_IN_DOCKER=1 PRISMGEO_NO_NOTIFY=1 PRISMGEO_HOST=0.0.0.0 PRISMGEO_PORT=3333 PRISMGEO_DB_PATH=/app/data/prismgeo.db
WORKDIR /app
RUN npm install -g pnpm@10.34.9
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/crawler/package.json packages/crawler/
COPY packages/db/package.json packages/db/
COPY packages/mcp/package.json packages/mcp/
RUN pnpm install --prod --frozen-lockfile && rm -rf /root/.local/share/pnpm /root/.cache
COPY --from=litestream /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY --from=build --chown=node:node /out /app
COPY deploy/cloudflare/litestream.yml /etc/litestream.yml
COPY deploy/cloudflare/start.sh /start.sh
RUN install -d -o node -g node -m 700 /app/data
USER node
EXPOSE 3333
WORKDIR /app/apps/web
CMD ["sh", "/start.sh"]
