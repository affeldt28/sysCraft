#!/bin/sh
# All fixture application code runs beside a disposable nested Docker daemon.
set -eu
cd "$(dirname "$0")/../.."
engine=''
worker=''
cleanup() {
  if [ -n "$worker" ]; then docker rm -fv "$worker" >/dev/null 2>&1 || true; fi
  if [ -n "$engine" ]; then docker rm -fv "$engine" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT INT TERM
docker compose build development
engine="$(docker run --detach --privileged --label io.syscraft.integration=true --env DOCKER_TLS_CERTDIR= --volume /var/run --volume /var/lib/syscraft docker:29-dind --host=unix:///var/run/docker.sock --storage-driver=vfs)"
ready=false
for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
  if docker exec "$engine" docker info >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [ "$ready" != true ]; then docker logs "$engine"; exit 1; fi
worker="$(docker create --label io.syscraft.integration=true --volumes-from "$engine" --mount "type=bind,source=$PWD,target=/input,readonly" --env SYSCRAFT_CONTAINER=1 --env SYSCRAFT_GITHUB_TEST=disposable-engine syscraft-development-development python3 /input/ops/github/test_deployment.py -v)"
docker start --attach "$worker"
status="$(docker inspect --format '{{.State.ExitCode}}' "$worker")"
exit "$status"
