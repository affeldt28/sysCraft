#!/usr/bin/env bash
# Disposable nested Engine. Only its loopback test endpoints are exposed, never the host daemon.
set -euo pipefail
if [[ "${CI:-}" != "true" ]]; then
  echo "Run this on a disposable CI runner. It launches a privileged, dedicated Docker-in-Docker daemon." >&2
  exit 1
fi
root="$(cd "$(dirname "$0")/../.." && pwd)"
directory="$(mktemp -d /tmp/ferrix-docker-test.XXXXXX)"
container=""
proxy=""
cleanup() {
  if [[ -n "$proxy" ]]; then kill "$proxy" 2>/dev/null || true; wait "$proxy" 2>/dev/null || true; fi
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -rf "$directory"
}
trap cleanup EXIT
container="$(docker run --detach --label io.ferrix.integration=true --label "io.ferrix.test-run=${directory##*/}" --privileged --publish 127.0.0.1:18080:8080 --publish 127.0.0.1:23750:2375 --env DOCKER_TLS_CERTDIR= docker:29-dind --host=tcp://0.0.0.0:2375 --tls=false --storage-driver=vfs --label=io.ferrix.integration=true)"
echo "Disposable Docker test container: $container"
ready=false
for attempt in {1..90}; do
  if docker exec "$container" docker --host tcp://127.0.0.1:2375 info >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != "true" ]]; then docker logs "$container"; exit 1; fi
cd "$root/apps/console"
bun other/docker-test-proxy.ts "$directory/docker.sock" &
proxy=$!
for attempt in {1..20}; do [[ -S "$directory/docker.sock" ]] && break; sleep 0.1; done
if [[ "${FERRIX_TEST_BROWSER_HOSTING:-}" == "1" ]]; then
 FERRIX_TEST_DOCKER_SOCKET="$directory/docker.sock" bun run test:e2e e2e/hosting.spec.ts
else
 FERRIX_TEST_DOCKER_SOCKET="$directory/docker.sock" bun other/test-real-docker.ts
 FERRIX_TEST_DOCKER_SOCKET="$directory/docker.sock" bun other/test-hosting.ts
fi
