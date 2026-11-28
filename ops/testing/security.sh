#!/usr/bin/env bash
# The Rust test shares a network namespace with a disposable nested engine, never production Docker.
set -euo pipefail
[[ "${CI:-}" == "true" ]] || { echo 'Requires CI=true for disposable integration fixtures.' >&2; exit 1; }
root="$(cd "$(dirname "$0")/../.." && pwd)"
engine=""
worker=""
cleanup() {
  if [[ "${SYSCRAFT_TEST_KEEP_FIXTURE:-}" == "1" ]]; then
    printf '%s\n%s\n' "$engine" "$worker" > /tmp/syscraft-security-fixture-ids
    return
  fi
  if [[ -n "$worker" && -n "${SYSCRAFT_TEST_CACHE_IMAGE:-}" ]]; then docker commit "$worker" "$SYSCRAFT_TEST_CACHE_IMAGE" >/dev/null 2>&1 || true; fi
  [[ -z "$worker" ]] || docker rm -fv "$worker" >/dev/null 2>&1 || true
  [[ -z "$engine" ]] || docker rm -fv "$engine" >/dev/null 2>&1 || true
}
trap cleanup EXIT
engine="$(docker run --detach --privileged --label io.syscraft.integration=true --env HTTP_PROXY --env HTTPS_PROXY --env NO_PROXY --env DOCKER_TLS_CERTDIR= --volume /var/run docker:29-dind --host=unix:///var/run/docker.sock --storage-driver=vfs --label=io.syscraft.integration=true)"
ready=false
for attempt in {1..90}; do
  if docker exec "$engine" docker info >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == "true" ]] || { echo 'Disposable engine did not become ready.' >&2; exit 1; }
if [[ "${SYSCRAFT_TEST_PRELOAD_DATABASE_IMAGES:-}" == "1" ]]; then
 docker image save crowdsecurity/crowdsec:v1.8.1 traefik:v3.7.15 mariadb:11.8 wordpress:7.1.3-php8.4-apache wordpress:cli-2.12.0-php8.4 | docker exec -i "$engine" docker load >/dev/null
fi
worker="$(docker create --label io.syscraft.integration=true --network "container:$engine" --volumes-from "$engine" --mount "type=bind,source=$root,target=/workspace,readonly" --env SYSCRAFT_SECURITY_TEST=disposable-nested-engine --env CARGO_NET_OFFLINE --env RUSTUP_TOOLCHAIN=1.99.1 --env CARGO_TARGET_DIR=/tmp/target --workdir /workspace  --entrypoint cargo "${SYSCRAFT_TEST_RUST_IMAGE:-rust:1.99.1-slim}" test --locked -p syscraft-agent --test security_management "${SYSCRAFT_TEST_SECURITY_FILTER:-}" -- --ignored --nocapture --test-threads=1)"
docker start --attach "$worker"
status="$(docker inspect --format '{{.State.ExitCode}}' "$worker")"
exit "$status"
