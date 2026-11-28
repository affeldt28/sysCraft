# Isolated integration-test agent. Runs next to the disposable Docker daemon so native SQLx
# reaches private engine addresses on macOS as well as Linux CI runners.
FROM rust:1.99.1-slim
RUN apt-get update && apt-get install -y --no-install-recommends socat && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY Cargo.toml Cargo.lock ./
COPY apps/agent apps/agent
COPY apps/core apps/core
COPY apps/database apps/database
RUN cargo build --locked -p syscraft-agent
COPY start-agent.sh /usr/local/bin/start-syscraft-test-agent
ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-syscraft-test-agent"]
