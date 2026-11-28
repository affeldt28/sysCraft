#!/usr/bin/env bash
# Disposable nested Engine. Only its loopback test endpoints are exposed, never the host daemon.
set -euo pipefail
if [[ "${CI:-}" != "true" ]]; then
  echo "Run this on a disposable CI runner. It launches a privileged, dedicated Docker-in-Docker daemon." >&2
  exit 1
fi
root="$(cd "$(dirname "$0")/../.." && pwd)"
directory="$(mktemp -d /tmp/syscraft-docker-test.XXXXXX)"
container=""
proxy=""
cleanup() {
  if [[ -f "$directory/browser-agent.id" ]]; then
    agent_id="$(cat "$directory/browser-agent.id")"
    if [[ "$agent_id" =~ ^[a-f0-9]{64}$ ]]; then docker rm -fv "$agent_id" >/dev/null 2>&1 || true; fi
  fi
  if [[ -n "$proxy" ]]; then kill "$proxy" 2>/dev/null || true; wait "$proxy" 2>/dev/null || true; fi
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -rf "$directory"
}
trap cleanup EXIT
container="$(docker run --detach --label io.syscraft.integration=true --label "io.syscraft.test-run=${directory##*/}" --privileged --publish 127.0.0.1:18080:8080 --publish 127.0.0.1:23750:2375 --publish 127.0.0.1:19081:9081 --volume /var/run --env HTTP_PROXY --env HTTPS_PROXY --env NO_PROXY --env DOCKER_TLS_CERTDIR= docker:29-dind --host=tcp://0.0.0.0:2375 --tls=false --storage-driver=vfs --label=io.syscraft.integration=true)"
echo "Disposable Docker test container: $container"
ready=false
for attempt in {1..90}; do
  if docker exec "$container" docker --host tcp://127.0.0.1:2375 info >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != "true" ]]; then docker logs "$container"; exit 1; fi
if [[ "${SYSCRAFT_TEST_PRELOAD_DATABASE_IMAGES:-}" == "1" ]]; then
 docker image save mariadb:11.8 postgres:18 | docker exec -i "$container" docker load >/dev/null
fi
if [[ "${SYSCRAFT_TEST_SECURITY_BROWSER:-}" == "1" ]]; then
 docker image save crowdsecurity/crowdsec:v1.8.1 traefik:v3.7.15 wordpress:7.1.3-php8.4-apache wordpress:cli-2.12.0-php8.4 | docker exec -i "$container" docker load >/dev/null
fi
cd "$root/apps/console"
bun other/docker-test-proxy.ts "$directory/docker.sock" &
proxy=$!
for attempt in {1..20}; do [[ -S "$directory/docker.sock" ]] && break; sleep 0.1; done
if [[ "${SYSCRAFT_TEST_BROWSER_HOSTING:-}" == "1" ]]; then
 mkdir -p "$directory/build/apps"
 cp "$root/Cargo.toml" "$root/Cargo.lock" "$directory/build/"
 for app in agent core database; do
   mkdir -p "$directory/build/apps/$app"
   cp "$root/apps/$app/Cargo.toml" "$directory/build/apps/$app/"
   cp -R "$root/apps/$app/src" "$directory/build/apps/$app/"
 done
 cp "$root/ops/testing/agent-browser.Dockerfile" "$directory/build/Dockerfile"
 cp "$root/ops/testing/agent-browser-start.sh" "$directory/build/start-agent.sh"
 image="${SYSCRAFT_TEST_AGENT_IMAGE:-}"
 if [[ -z "$image" ]]; then image="$(docker build --quiet "$directory/build")"; else docker image inspect "$image" >/dev/null; fi
 specs=(e2e/hosting.spec.ts e2e/databases.spec.ts)
 if [[ "${SYSCRAFT_TEST_SECURITY_BROWSER:-}" == "1" || "${SYSCRAFT_TEST_HOSTING_BROWSER_ONLY:-}" == "1" ]]; then specs=(e2e/hosting.spec.ts); fi
 if [[ "${SYSCRAFT_TEST_DATABASE_BROWSER_ONLY:-}" == "1" ]]; then specs=(e2e/databases.spec.ts); fi
 result=0
 SYSCRAFT_TEST_AGENT_ID_FILE="$directory/browser-agent.id" SYSCRAFT_TEST_AGENT_IMAGE="$image" SYSCRAFT_TEST_ENGINE_CONTAINER="$container" SYSCRAFT_TEST_DOCKER_SOCKET="$directory/docker.sock" bun run test:e2e "${specs[@]}" || result=$?
 if [[ "$result" != "0" ]]; then
   docker logs --tail 40 "$container" >&2 || true
   if [[ -f "$directory/browser-agent.id" ]]; then docker logs --tail 20 "$(cat "$directory/browser-agent.id")" >&2 || true; fi
   exit "$result"
 fi
else
 SYSCRAFT_TEST_DOCKER_SOCKET="$directory/docker.sock" bun other/test-real-docker.ts
 SYSCRAFT_TEST_DOCKER_SOCKET="$directory/docker.sock" bun other/test-hosting.ts
fi
