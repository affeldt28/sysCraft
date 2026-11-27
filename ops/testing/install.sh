#!/bin/sh
# Host orchestration only; test code and application builds run in containers.
set -eu
cd "$(dirname "$0")/../.."
test_engine="ferrix-install-engine-$$"
test_worker="ferrix-install-worker-$$"
cleanup() {
  docker rm -fv "$test_worker" "$test_engine" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker build --target production -t ferrix-installer-smoke:local .
docker run -d --privileged --name "$test_engine" --hostname "$test_engine" \
  -v /var/run -v /srv/ferrix docker:29-dind \
  dockerd --host unix:///var/run/docker.sock --storage-driver=vfs >/dev/null
test_attempt=0
until docker exec "$test_engine" docker info >/dev/null 2>&1; do
  test_attempt=$((test_attempt + 1))
  if [ "$test_attempt" -ge 60 ]; then docker logs "$test_engine"; exit 1; fi
  sleep 1
done
docker image save ferrix-installer-smoke:local | docker exec -i "$test_engine" docker image load
docker run --name "$test_worker" --volumes-from "$test_engine" \
  --mount "type=bind,source=$(pwd),target=/input,readonly" \
  -e FERRIX_INSTALL_SMOKE=disposable-engine \
  -e "FERRIX_TEST_ENGINE_HOSTNAME=$test_engine" \
  ferrix-installer-smoke:local python3 /input/ops/testing/install-smoke.py
