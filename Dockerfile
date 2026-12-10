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
ENV SYSCRAFT_CONTAINER=1

FROM development AS builder
ARG TARGETARCH
ARG SYSCRAFT_GIT_SHA=unknown
RUN bun run --filter web build && SYSCRAFT_GIT_SHA="${SYSCRAFT_GIT_SHA}" cargo build --release --locked -p syscraft-agent
RUN python3 -c 'import bz2, hashlib, os, urllib.request; arch = os.environ["TARGETARCH"]; base = "https://github.com/restic/restic/releases/download/v0.19.1/"; name = f"restic_0.19.1_linux_{arch}.bz2"; sums = urllib.request.urlopen(base + "SHA256SUMS", timeout=60).read().decode(); expected = next(l.split()[0] for l in sums.splitlines() if l.strip().endswith(name)); data = urllib.request.urlopen(base + name, timeout=120).read(); assert hashlib.sha256(data).hexdigest() == expected, "restic checksum mismatch"; open("/usr/local/bin/restic", "wb").write(bz2.decompress(data)); os.chmod("/usr/local/bin/restic", 0o755)'
RUN mkdir -p /workspace/.release-meta && if [ -f /workspace/source-ref ]; then cp /workspace/source-ref /workspace/.release-meta/source-ref; fi

FROM debian:trixie-slim AS production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata libssl3t64 && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=builder /usr/local/bin/restic /usr/local/bin/restic
COPY --from=builder /workspace/target/release/syscraft-agent /usr/local/bin/syscraft-agent
RUN mkdir -p /workspace/target/release && ln -sf /usr/local/bin/syscraft-agent /workspace/target/release/syscraft-agent
WORKDIR /workspace
COPY --from=builder /workspace/package.json /workspace/bun.lock /workspace/version.json /workspace/
COPY --from=builder /workspace/apps/console/package.json /workspace/apps/console/package.json
COPY --from=builder /workspace/packages/api-contract/package.json /workspace/packages/api-contract/package.json
COPY --from=builder /workspace/packages/typescript-config/package.json /workspace/packages/typescript-config/package.json
COPY --from=builder /workspace/tooling/rust/package.json /workspace/tooling/rust/package.json
RUN bun install --frozen-lockfile --production --ignore-scripts
COPY --from=builder /workspace/apps/console/dist /workspace/apps/console/dist
COPY --from=builder /workspace/apps/console/drizzle /workspace/apps/console/drizzle
COPY --from=builder /workspace/apps/console/other/container-setup.ts /workspace/apps/console/other/initialize-db.ts /workspace/apps/console/other/setup-admin.ts /workspace/apps/console/other/
COPY --from=builder /workspace/apps/console/src/lib/server /workspace/apps/console/src/lib/server
COPY --from=builder /workspace/packages/api-contract/src /workspace/packages/api-contract/src
COPY --from=builder /workspace/ops/containers /workspace/ops/containers
COPY --from=builder /workspace/ops/production /workspace/ops/production
COPY --from=builder /workspace/ops/github /workspace/ops/github
COPY --from=builder /workspace/tooling/database-keys.ts /workspace/tooling/database-keys.ts
COPY --from=builder /workspace/.release-meta/ /workspace/
ENV SYSCRAFT_CONTAINER=1
ENV SYSCRAFT_RESTIC_BIN=/usr/local/bin/restic
CMD ["bun", "--env-file=/etc/syscraft/app.env", "ops/containers/serve.ts"]
