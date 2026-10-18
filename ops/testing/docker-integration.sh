#!/usr/bin/env bash
# Runs only in a disposable CI host; creates and removes its own nested daemon.
set -euo pipefail
if [[ "${CI:-}" != "true" ]]; then
  echo "Run this on a disposable CI runner. It launches a privileged, dedicated Docker-in-Docker daemon." >&2
  exit 1
fi
root="$(cd "$(dirname "$0")/../.." && pwd)"
directory="$(mktemp -d /tmp/ferrix-docker-test.XXXXXX)"
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$directory"
}
trap cleanup EXIT
container="$(docker run --detach --privileged --env DOCKER_TLS_CERTDIR= --mount "type=bind,source=$directory,target=/ferrix-test" docker:29-dind --host=unix:///ferrix-test/docker.sock --storage-driver=vfs --label=io.ferrix.integration=true)"
for attempt in {1..90}; do
  if [[ -S "$directory/docker.sock" ]]; then
    docker exec "$container" chmod 666 /ferrix-test/docker.sock
    if docker exec "$container" docker --host unix:///ferrix-test/docker.sock info >/dev/null 2>&1; then break; fi
  fi
  sleep 1
done
cd "$root/apps/console"
FERRIX_TEST_DOCKER_SOCKET="$directory/docker.sock" bun other/test-real-docker.ts
