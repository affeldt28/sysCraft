FROM oven/bun:1.4.2 AS bun
FROM node:24-bookworm-slim AS node
FROM docker:29-cli AS docker
FROM rust:1.99.1-slim AS development
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates pkg-config libssl-dev git python3 python3-yaml && rm -rf /var/lib/apt/lists/*
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /workspace
COPY . .
RUN bun install --frozen-lockfile
ENV FERRIX_CONTAINER=1

FROM development AS production
RUN bun run --filter web build && cargo build --release --locked -p ferrix-agent
CMD ["bun", "--env-file=/srv/ferrix/config/app.env", "ops/containers/serve.ts"]
