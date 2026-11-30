#!/bin/sh
# Host orchestration only; project commands use a disposable Docker daemon.
set -eu
case "${1:-}" in
  start|start-empty)
    docker build --target development -t syscraft-ci:local .
    docker run -d --name syscraft-ci-engine --hostname syscraft-ci-engine \
      --privileged --volume /var/run --volume /tmp --volume /workspace \
      --volume /var/lib/syscraft --volume /etc/syscraft --volume /run/syscraft \
      --env DOCKER_TLS_CERTDIR= docker:29-dind \
      --host unix:///var/run/docker.sock --storage-driver=vfs --label io.syscraft.integration=true
    docker run -d --name syscraft-ci-worker --network container:syscraft-ci-engine \
      --volumes-from syscraft-ci-engine --workdir /workspace \
      --env CI=true --env SYSCRAFT_CONTAINER=1 syscraft-ci:local sleep infinity
    docker create --name syscraft-ci-source syscraft-ci:local >/dev/null
    docker cp syscraft-ci-source:/workspace/. - | docker cp - syscraft-ci-worker:/workspace
    docker rm syscraft-ci-source >/dev/null
    ready=false
    for attempt in $(seq 1 90); do
      if docker exec syscraft-ci-worker docker info >/dev/null 2>&1; then ready=true; break; fi
      sleep 1
    done
    [ "$ready" = true ] || { docker logs syscraft-ci-engine; exit 1; }
    docker exec syscraft-ci-worker sh -c 'umask 077; printf "SYSCRAFT_AGENT_TOKEN=%s\n" "$(openssl rand -hex 32)" > /tmp/syscraft-ci.env'
    docker exec syscraft-ci-worker bun install --frozen-lockfile
    if [ "$1" = start ]; then
      docker exec syscraft-ci-worker docker run -d --name syscraft-ci-postgres --network host \
        --env POSTGRES_USER=syscraft_e2e \
        --env "POSTGRES_PASSWORD=${SYSCRAFT_CI_DATABASE_PASSWORD:-isolated-ci-postgres-password}" \
        --env "POSTGRES_DB=${SYSCRAFT_CI_DATABASE:-syscraft_e2e}" postgres:18
    fi
    ;;
  run)
    shift
    docker exec --env SYSCRAFT_TEST_DATABASE_URL \
      --env SYSCRAFT_TEST_AGENT_PID_FILE --env SYSCRAFT_TEST_BROWSER_HOSTING \
      --env SYSCRAFT_TEST_HOSTING_BROWSER_ONLY --env SYSCRAFT_TEST_DATABASE_BROWSER_ONLY \
      --env SYSCRAFT_RESTIC_BIN --env SYSCRAFT_TEST_MINIO_BIN \
      --env SYSCRAFT_TEST_BACKUP_TOOLS syscraft-ci-worker \
      sh -c 'set -a; . /tmp/syscraft-ci.env; set +a; exec "$@"' sh "$@"
    ;;
  stop)
    docker rm -fv syscraft-ci-source >/dev/null 2>&1 || true
    docker rm -fv syscraft-ci-worker >/dev/null 2>&1 || true
    docker rm -fv syscraft-ci-engine >/dev/null 2>&1 || true
    ;;
  *) echo 'Usage: ci-worker.sh {start|start-empty|run COMMAND...|stop}' >&2; exit 2 ;;
esac
