#!/usr/bin/env bash
# The Rust test shares a network namespace with a disposable nested engine, never production Docker.
set -euo pipefail
[[ "${CI:-}" == "true" ]] || { echo 'Requires CI=true for disposable integration fixtures.' >&2; exit 1; }
root="$(cd "$(dirname "$0")/../.." && pwd)"
engine=""
worker=""
restore_tools=""
cleanup() {
  [[ -z "$worker" ]] || docker rm -fv "$worker" >/dev/null 2>&1 || true
  [[ -z "$engine" ]] || docker rm -fv "$engine" >/dev/null 2>&1 || true
  [[ -z "$restore_tools" ]] || rm -rf "$restore_tools"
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
 docker image save mariadb:11.8 postgres:18 | docker exec -i "$engine" docker load >/dev/null
fi
restore=()
if [[ -n "${SYSCRAFT_RESTIC_BIN:-}" ]]; then
  restore_tools="$(mktemp -d /tmp/syscraft-database-restore-tools.XXXXXX)"
  cp "$SYSCRAFT_RESTIC_BIN" "$restore_tools/restic"
  chmod 0755 "$restore_tools/restic"
  restore=(--mount "type=bind,source=$restore_tools/restic,target=/tmp/syscraft-test-restic,readonly" --env SYSCRAFT_RESTIC_BIN=/tmp/syscraft-test-restic --env SYSCRAFT_BACKUP_ROOT=/tmp/syscraft-database-restore)
fi
worker="$(docker create "${restore[@]}" --label io.syscraft.integration=true --network "container:$engine" --volumes-from "$engine" --mount "type=bind,source=$root,target=/workspace,readonly" --env SYSCRAFT_DATABASE_INSTANCE_TEST=disposable-nested-engine --env CARGO_NET_OFFLINE --env RUSTUP_TOOLCHAIN=1.99.1 --env RUST_MIN_STACK=8388608 --env CARGO_TARGET_DIR=/tmp/target --workdir /workspace  --entrypoint cargo "${SYSCRAFT_TEST_RUST_IMAGE:-rust:1.99.1-slim}" test --locked -p syscraft-agent --test database_instances "${SYSCRAFT_TEST_INSTANCE_FILTER:-}" -- --ignored --nocapture)"
docker start --attach "$worker"
status="$(docker inspect --format '{{.State.ExitCode}}' "$worker")"
exit "$status"
