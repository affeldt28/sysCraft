#!/bin/sh
# SysCraft host bootstrap. Application code, builds and migrations run in containers.
set +x
set -eu
umask 077

installer_repository=affeldt28/syscraft
installer_root=/var/lib/syscraft/installer
installer_config=/etc/syscraft
installer_temp=''
installer_terminal_state=''

log() { printf '%s\n' "[syscraft] $*"; }
die() { printf '%s\n' "[syscraft] $*" >&2; exit 1; }
cleanup() {
  if [ -n "$installer_terminal_state" ]; then stty "$installer_terminal_state" <&3 || true; fi
  if [ -n "$installer_temp" ]; then rm -rf -- "$installer_temp"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

download() {
  if command -v curl >/dev/null 2>&1; then
    curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
      --retry 3 --connect-timeout 15 --max-time 300 "$1" --output "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget --quiet --https-only --timeout=300 --tries=3 --output-document="$2" "$1"
  else
    die 'Install curl or wget, then run the installer again.'
  fi
}

terminal() {
  [ "${SYSCRAFT_NONINTERACTIVE:-0}" != 1 ] || die 'Set SYSCRAFT_PUBLIC_URL, SYSCRAFT_ADMIN_EMAIL and SYSCRAFT_ADMIN_PASSWORD_FILE for an unattended first installation.'
  if ! ( : </dev/tty ) 2>/dev/null; then die 'No terminal available. Use the unattended installation variables documented in README.md.'; fi
  exec 3<>/dev/tty
}

prepare_directories() {
  for installer_directory in /var/lib/syscraft "$installer_config" /var/lib/syscraft/agent /run/syscraft /var/lib/syscraft/backups /var/lib/syscraft/console "$installer_root" "$installer_root/releases" /var/lib/syscraft/caddy /var/lib/syscraft/caddy/data /var/lib/syscraft/caddy/config; do
    [ ! -L "$installer_directory" ] || die "Refusing a symlink at $installer_directory."
    mkdir -p "$installer_directory"
    chmod 700 "$installer_directory"
  done
  # Preserve the database directory's ownership and permissions on repeat installs.
  [ ! -L /var/lib/syscraft/postgres ] || die 'Refusing a symlink at /var/lib/syscraft/postgres.'
  # PostgreSQL 18 creates its private PGDATA below this mount root and drops UID.
  # Allow traversal of a new root; the database's own directory remains mode 700.
  if [ ! -d /var/lib/syscraft/postgres ]; then mkdir /var/lib/syscraft/postgres; chmod 711 /var/lib/syscraft/postgres; fi
}

check_disk_space() {
  if ! command -v df >/dev/null 2>&1; then return; fi
  installer_min_mb=${SYSCRAFT_MIN_FREE_MB:-1024}
  case "$installer_min_mb" in ''|*[!0-9]*) die 'SYSCRAFT_MIN_FREE_MB must be a positive integer.';; esac
  installer_free_kb=$(df -Pk /var/lib/syscraft 2>/dev/null | awk 'NR==2 {print $4}') || return 0
  case "$installer_free_kb" in ''|*[!0-9]*) return 0;; esac
  installer_req_kb=$((installer_min_mb * 1024))
  [ "$installer_free_kb" -ge "$installer_req_kb" ] ||
    die "Insufficient disk space in /var/lib/syscraft (need at least ${installer_min_mb} MiB free)."
}

check_ports() {
  [ ! -f "$installer_config/install-complete" ] || return 0
  [ "${SYSCRAFT_SKIP_PORT_CHECK:-0}" != 1 ] || return 0
  command -v ss >/dev/null 2>&1 || return 0
  installer_ports="127.0.0.1:3000"
  if [ "$SYSCRAFT_HTTPS_PROXY" = caddy ]; then
    installer_ports="80 443 3000"
  fi
  installer_listeners=$(ss -H -lnt 2>/dev/null || true)
  for installer_port_spec in $installer_ports; do
    case "$installer_port_spec" in
      127.0.0.1:3000)
        if printf '%s\n' "$installer_listeners" | grep -Eq '(127\.0\.0\.1|\*|0\.0\.0\.0|\[::\]):3000([[:space:]]|$)'; then
          die 'Port 3000 is already in use. Stop or reconfigure the conflicting service manually (SysCraft never stops existing services).'
        fi
        ;;
      *)
        if printf '%s\n' "$installer_listeners" | grep -Eq ":${installer_port_spec}([[:space:]]|$)"; then
          die "Port ${installer_port_spec} is already in use by an existing web server (Nginx, Apache, Traefik, Plesk, etc.). Use SYSCRAFT_HTTPS_PROXY=external or free port ${installer_port_spec}; SysCraft never stops existing services."
        fi
        ;;
    esac
  done
}

verify_checksum() {
  installer_archive="$1"
  if [ -n "${SYSCRAFT_RELEASE_SHA256:-}" ]; then
    command -v sha256sum >/dev/null 2>&1 || die 'Install sha256sum (coreutils) to verify release checksums.'
    printf '%s\n' "$SYSCRAFT_RELEASE_SHA256" | grep -Eq '^[a-f0-9]{64}$' || die 'SYSCRAFT_RELEASE_SHA256 must be 64 lowercase hex characters.'
    installer_actual_sha=$(sha256sum "$installer_archive" | awk '{print $1}')
    [ "$installer_actual_sha" = "$SYSCRAFT_RELEASE_SHA256" ] ||
      die "Downloaded archive SHA-256 mismatch (expected $SYSCRAFT_RELEASE_SHA256, got $installer_actual_sha)."
  fi
}

migration_count() {
  installer_journal="$1/apps/console/drizzle/meta/_journal.json"
  if [ -f "$installer_journal" ]; then
    installer_count=$(grep -c '"idx"' "$installer_journal" 2>/dev/null || true)
    case "$installer_count" in ''|0) printf '1';; *) printf '%s' "$installer_count";; esac
  else
    printf '1'
  fi
}

record_history() {
  installer_event="$1"
  installer_from="$2"
  installer_to="$3"
  installer_outcome="$4"
  installer_ts=$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || printf 'unknown')
  printf '{"timestamp":"%s","action":"%s","from":"%s","to":"%s","outcome":"%s"}\n' \
    "$installer_ts" "$installer_event" "$installer_from" "$installer_to" "$installer_outcome" \
    >>"$installer_root/upgrade-history.jsonl"
  chmod 600 "$installer_root/upgrade-history.jsonl"
}

prune_releases() {
  installer_keep_cur=$(readlink "$installer_root/current" 2>/dev/null || true)
  installer_keep_prev=$(readlink "$installer_root/previous" 2>/dev/null || true)
  installer_kept=0
  for installer_dir in $(ls -1dt "$installer_root"/releases/release.* 2>/dev/null || true); do
    if [ "$installer_dir" = "$installer_keep_cur" ] || [ "$installer_dir" = "$installer_keep_prev" ]; then
      continue
    fi
    installer_kept=$((installer_kept + 1))
    if [ "$installer_kept" -gt 1 ]; then
      rm -rf -- "$installer_dir"
    fi
  done
}

docker_packages() {
  [ "${SYSCRAFT_INSTALL_DOCKER:-1}" = 1 ] || die 'Docker is missing. Install Docker Engine and its Compose plugin, then retry.'
  [ -r /etc/os-release ] || die 'Install Docker Engine and its Compose plugin before installing SysCraft on this distribution.'
  installer_distribution=$(. /etc/os-release; printf '%s' "$ID")
  installer_codename=$(. /etc/os-release; printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}")
  case "$installer_distribution" in ubuntu|debian) ;; *) die 'Automatic Docker installation supports Ubuntu and Debian. Install Docker Engine and Compose manually on this distribution.';; esac
  [ -n "$installer_codename" ] || die 'Cannot determine the distribution codename.'
  for installer_package in docker.io docker-compose podman-docker containerd runc; do
    if dpkg-query -W -f='${Status}' "$installer_package" 2>/dev/null | grep -q 'install ok installed'; then
      die "Existing package $installer_package conflicts with Docker CE. Resolve it using Docker's installation guide; no packages were removed."
    fi
  done
  log "Installing Docker Engine and Compose from Docker's official $installer_distribution repository."
  apt-get update
  apt-get install -y ca-certificates curl tar gzip util-linux
  install -m 0755 -d /etc/apt/keyrings
  download "https://download.docker.com/linux/$installer_distribution/gpg" /etc/apt/keyrings/docker.asc
  chmod 644 /etc/apt/keyrings/docker.asc
  installer_architecture=$(dpkg --print-architecture)
  cat >/etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/$installer_distribution
Suites: $installer_codename
Components: stable
Architectures: $installer_architecture
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

check_docker() {
  if ! command -v docker >/dev/null 2>&1; then docker_packages; fi
  case "${DOCKER_HOST:-unix:///var/run/docker.sock}" in unix:///var/run/docker.sock) ;; *) die 'Use the local Docker Engine at /var/run/docker.sock, not a remote daemon.';; esac
  installer_endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  [ "$installer_endpoint" = unix:///var/run/docker.sock ] || die 'The selected Docker context is not the local Engine at /var/run/docker.sock.'
  if ! docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
      systemctl enable --now docker
    elif command -v service >/dev/null 2>&1; then
      service docker start
    else
      die 'Start the local Docker daemon, then run the installer again.'
    fi
  fi
  docker info >/dev/null 2>&1 || die 'The local Docker daemon is unavailable.'
  if ! docker compose version >/dev/null 2>&1 || ! docker buildx version >/dev/null 2>&1; then
    if [ "${SYSCRAFT_INSTALL_DOCKER:-1}" = 1 ] && command -v apt-get >/dev/null 2>&1 && dpkg-query -W -f='${Status}' docker-ce 2>/dev/null | grep -q 'install ok installed'; then
      apt-get update
      apt-get install -y docker-buildx-plugin docker-compose-plugin
    else
      die 'Install Docker Buildx and the Compose plugin, then retry.'
    fi
  fi
  installer_compose_version=$(docker compose version --short | sed 's/^v//')
  installer_compose_major=${installer_compose_version%%.*}
  installer_compose_rest=${installer_compose_version#*.}
  installer_compose_minor=${installer_compose_rest%%.*}
  case "$installer_compose_major" in ''|*[!0-9]*) die 'Cannot determine the Compose version.';; esac
  case "$installer_compose_minor" in ''|*[!0-9]*) die 'Cannot determine the Compose version.';; esac
  if [ "$installer_compose_major" -lt 2 ] || { [ "$installer_compose_major" -eq 2 ] && [ "$installer_compose_minor" -lt 20 ]; }; then die 'Docker Compose 2.20 or newer is required.'; fi
}

configuration() {
  SYSCRAFT_PUBLIC_URL=${SYSCRAFT_PUBLIC_URL:-$(cat "$installer_config/public-url" 2>/dev/null || true)}
  SYSCRAFT_ADMIN_EMAIL=${SYSCRAFT_ADMIN_EMAIL:-$(cat "$installer_config/admin-email" 2>/dev/null || true)}
  SYSCRAFT_ADMIN_NAME=${SYSCRAFT_ADMIN_NAME:-$(cat "$installer_config/admin-name" 2>/dev/null || true)}
  SYSCRAFT_ADMIN_NAME=${SYSCRAFT_ADMIN_NAME:-Administrator}
  SYSCRAFT_HTTPS_PROXY=${SYSCRAFT_HTTPS_PROXY:-$(cat "$installer_config/https-proxy" 2>/dev/null || true)}
  SYSCRAFT_HTTPS_PROXY=${SYSCRAFT_HTTPS_PROXY:-caddy}
  if [ -z "$SYSCRAFT_PUBLIC_URL" ]; then terminal; printf 'Public HTTPS URL (https://panel.example.com): ' >&3; IFS= read -r SYSCRAFT_PUBLIC_URL <&3; fi
  if [ -z "$SYSCRAFT_ADMIN_EMAIL" ]; then terminal; printf 'Administrator email: ' >&3; IFS= read -r SYSCRAFT_ADMIN_EMAIL <&3; fi
  SYSCRAFT_PUBLIC_URL=${SYSCRAFT_PUBLIC_URL%/}
  printf '%s\n' "$SYSCRAFT_PUBLIC_URL" | grep -Eq '^https://(\[[a-fA-F0-9:]+\]|[A-Za-z0-9][A-Za-z0-9.-]*)(:[0-9]{1,5})?$' || die 'SYSCRAFT_PUBLIC_URL must be an HTTPS origin without a path, query, or credentials.'
  printf '%s\n' "$SYSCRAFT_ADMIN_EMAIL" | grep -Eq '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' || die 'Set a valid SYSCRAFT_ADMIN_EMAIL.'
  case "$SYSCRAFT_HTTPS_PROXY" in caddy|external) ;; *) die 'SYSCRAFT_HTTPS_PROXY must be caddy or external.';; esac
  if [ "$SYSCRAFT_HTTPS_PROXY" = caddy ]; then
    case "${SYSCRAFT_PUBLIC_URL#https://}" in *:*) die 'For custom HTTPS ports or IPv6 origins, use SYSCRAFT_HTTPS_PROXY=external.';; esac
  fi
  export SYSCRAFT_PUBLIC_URL SYSCRAFT_ADMIN_EMAIL SYSCRAFT_ADMIN_NAME SYSCRAFT_HTTPS_PROXY
  printf '%s\n' "$SYSCRAFT_PUBLIC_URL" >"$installer_config/public-url"
  printf '%s\n' "$SYSCRAFT_ADMIN_EMAIL" >"$installer_config/admin-email"
  printf '%s\n' "$SYSCRAFT_ADMIN_NAME" >"$installer_config/admin-name"
  printf '%s\n' "$SYSCRAFT_HTTPS_PROXY" >"$installer_config/https-proxy"
}

password() {
  installer_password=''
  if [ -f "$installer_config/install-complete" ]; then return; fi
  if [ -n "${SYSCRAFT_ADMIN_PASSWORD_FILE:-}" ]; then
    [ -f "$SYSCRAFT_ADMIN_PASSWORD_FILE" ] || die 'SYSCRAFT_ADMIN_PASSWORD_FILE must name a readable file.'
    installer_password=$(cat "$SYSCRAFT_ADMIN_PASSWORD_FILE")
  else
    terminal
    installer_terminal_state=$(stty -g <&3)
    stty -echo <&3
    printf 'Initial administrator password (12–128 characters): ' >&3
    IFS= read -r installer_password <&3
    printf '\nConfirm password: ' >&3
    IFS= read -r installer_confirmation <&3
    printf '\n' >&3
    stty "$installer_terminal_state" <&3
    installer_terminal_state=''
    [ "$installer_password" = "$installer_confirmation" ] || die 'Passwords do not match.'
    unset installer_confirmation
  fi
  [ "${#installer_password}" -ge 12 ] && [ "${#installer_password}" -le 128 ] || die 'Use a 12–128 character administrator password.'
  installer_newline='
'
  installer_carriage_return=$(printf '\r')
  case "$installer_password" in *"$installer_newline"*|*"$installer_carriage_return"*) die 'The password must be a single line.';; esac
}

launcher() {
  if [ -e /usr/local/bin/syscraft ] || [ -L /usr/local/bin/syscraft ]; then
    [ ! -L /usr/local/bin/syscraft ] && grep -q '^# SysCraft installer launcher$' /usr/local/bin/syscraft || die 'Refusing to replace an unrelated /usr/local/bin/syscraft command.'
  fi
  mkdir -p /usr/local/bin
  cat >"$installer_temp/syscraft" <<'EOF'
#!/bin/sh
# SysCraft installer launcher
set -eu
SYSCRAFT_PUBLIC_URL=${SYSCRAFT_PUBLIC_URL:-$(cat /etc/syscraft/public-url)}
SYSCRAFT_ADMIN_EMAIL=${SYSCRAFT_ADMIN_EMAIL:-$(cat /etc/syscraft/admin-email)}
SYSCRAFT_ADMIN_NAME=${SYSCRAFT_ADMIN_NAME:-$(cat /etc/syscraft/admin-name)}
SYSCRAFT_HTTPS_PROXY=${SYSCRAFT_HTTPS_PROXY:-$(cat /etc/syscraft/https-proxy)}
export SYSCRAFT_PUBLIC_URL SYSCRAFT_ADMIN_EMAIL SYSCRAFT_ADMIN_NAME SYSCRAFT_HTTPS_PROXY
exec sh /var/lib/syscraft/installer/current/syscraft "$@"
EOF
  install -m 0755 "$installer_temp/syscraft" /usr/local/bin/syscraft
}

check_update() {
  installer_previous=$(readlink "$installer_root/current") ||
    die 'An installer-managed SysCraft installation is required.'
  docker compose -f "$installer_previous/ops/production/compose.yaml" \
    exec -T console bun ops/containers/healthcheck.ts console </dev/null ||
    die 'The current SysCraft control plane is unhealthy. Resolve readiness issues before upgrading.'
  installer_available=$(docker compose -f "$installer_previous/ops/production/compose.yaml" \
    exec -T console bun ops/containers/check-release.ts --tag </dev/null) ||
    die 'Could not verify the release. Check that the console is running and can reach GitHub.'
  [ "$installer_available" = "$installer_update" ] ||
    die 'That release is no longer offered. Run sudo syscraft check-update.'
}

restore_runtime() {
  log 'Attempting to restart the previous application image.'
  docker image tag "$installer_previous_image" syscraft:local &&
    docker compose -f "$installer_previous/ops/production/compose.yaml" \
      up -d --no-build --wait --wait-timeout 180 console agent || return 1
  if [ "$SYSCRAFT_HTTPS_PROXY" = caddy ]; then
    docker compose -f "$installer_previous/ops/production/compose.yaml" \
      --profile edge up -d --no-build --wait --wait-timeout 180 caddy || return 1
  fi
}

backup_before_upgrade() {
  installer_pg=$(docker compose -f "$installer_previous/ops/production/compose.yaml" ps -q postgres 2>/dev/null || true)
  [ -n "$installer_pg" ] || return 0
  installer_dump="/var/lib/syscraft/backups/pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ 2>/dev/null || printf '%s' "$$").sql.gz"
  log "Capturing pre-upgrade PostgreSQL snapshot to $installer_dump."
  if docker compose -f "$installer_previous/ops/production/compose.yaml" \
    exec -T postgres pg_dump -U syscraft_cluster_admin -d syscraft 2>/dev/null | gzip >"$installer_dump"; then
    chmod 600 "$installer_dump"
  else
    rm -f -- "$installer_dump"
    die 'Pre-upgrade PostgreSQL snapshot failed. Aborting upgrade before applying changes.'
  fi
}

perform_rollback() {
  [ -f "$installer_config/install-complete" ] || die 'No completed SysCraft installation found to roll back.'
  installer_current=$(readlink "$installer_root/current") || die 'Missing current release symlink.'
  installer_previous=$(readlink "$installer_root/previous") || die 'No previous release is available for rollback.'
  [ -d "$installer_previous" ] || die 'Previous release directory no longer exists.'
  [ -f "$installer_root/rollback-image" ] || die 'No previous application image is recorded for rollback.'
  installer_previous_image=$(cat "$installer_root/rollback-image")
  installer_current_ref=$(cat "$installer_current/source-ref" 2>/dev/null || printf 'unknown')
  installer_prev_ref=$(cat "$installer_previous/source-ref" 2>/dev/null || printf 'unknown')

  installer_cur_migrations=$(migration_count "$installer_current")
  installer_prev_migrations=$(migration_count "$installer_previous")
  installer_live_migrations=''
  installer_pg=$(docker compose -f "$installer_current/ops/production/compose.yaml" ps -q postgres 2>/dev/null || true)
  if [ -n "$installer_pg" ]; then
    installer_live_migrations=$(docker compose -f "$installer_current/ops/production/compose.yaml" \
      exec -T postgres psql -U syscraft_cluster_admin -d syscraft -Atc 'SELECT count(*) FROM drizzle.__drizzle_migrations;' 2>/dev/null || true)
  fi
  if [ "$installer_cur_migrations" -gt "$installer_prev_migrations" ] || \
     { [ -n "$installer_live_migrations" ] && [ "$installer_live_migrations" -gt "$installer_prev_migrations" ] 2>/dev/null; }; then
    record_history rollback "$installer_current_ref" "$installer_prev_ref" refused_schema_incompatible
    die "Rollback refused: database schema migrations advanced beyond $installer_prev_ref ($installer_prev_migrations -> ${installer_live_migrations:-$installer_cur_migrations}). Restore from a pre-upgrade SQL backup manually."
  fi

  log "Rolling back SysCraft from $installer_current_ref to $installer_prev_ref."
  if ! restore_runtime; then
    record_history rollback "$installer_current_ref" "$installer_prev_ref" failed
    die 'Rollback failed while restarting the previous runtime.'
  fi
  ln -s "$installer_previous" "$installer_root/current.next.$$"
  mv -Tf "$installer_root/current.next.$$" "$installer_root/current"
  printf '%s\n' "$installer_prev_ref" >"$installer_config/install-complete"
  record_history rollback "$installer_current_ref" "$installer_prev_ref" succeeded
  log "Rollback to $installer_prev_ref completed and verified."
}

main() {
  installer_update=''
  installer_rollback=0
  case "${1:-}" in
    -h|--help)
      printf '%s\n' \
        'Usage: sudo sh install.sh [--non-interactive | --update <tag> | --rollback]' \
        'Variables: SYSCRAFT_REF (main), SYSCRAFT_PUBLIC_URL, SYSCRAFT_ADMIN_EMAIL, SYSCRAFT_ADMIN_NAME,' \
        'SYSCRAFT_ADMIN_PASSWORD_FILE, SYSCRAFT_HTTPS_PROXY (caddy|external), SYSCRAFT_INSTALL_DOCKER (1|0),' \
        'SYSCRAFT_RELEASE_SHA256, SYSCRAFT_MIN_FREE_MB (1024).'
      return
      ;;
    --update)
      [ "$#" = 2 ] && printf '%s\n' "$2" | grep -Eq '^v?(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})(-[0-9A-Za-z.-]+)?$' ||
        die 'Usage: sudo syscraft update <release-tag>'
      case "$2" in *[!a-zA-Z0-9._-]*) die 'Invalid release tag.';; esac
      installer_update=$2
      SYSCRAFT_NONINTERACTIVE=1
      ;;
    --rollback)
      installer_rollback=1
      SYSCRAFT_NONINTERACTIVE=1
      ;;
    --non-interactive) SYSCRAFT_NONINTERACTIVE=1;;
    '') ;;
    *) die 'Unknown option. Use --help.';;
  esac
  [ "$(uname -s)" = Linux ] || die 'Run this installer on the target Linux server.'
  [ "$(id -u)" = 0 ] || die 'Run the installer as root (sudo sh install.sh).'
  case "$(uname -m)" in x86_64|aarch64|arm64) ;; *) die 'The container toolchain requires an amd64 or arm64 server.';; esac
  prepare_directories
  command -v flock >/dev/null 2>&1 || die 'Install util-linux (flock), then retry.'
  exec 9>"$installer_root/install.lock"
  flock -n 9 || die 'Another SysCraft installation is running.'
  installer_temp=$(mktemp -d /tmp/syscraft-install.XXXXXX)

  if [ "$installer_rollback" = 1 ]; then
    unset SYSCRAFT_PUBLIC_URL SYSCRAFT_ADMIN_EMAIL SYSCRAFT_ADMIN_NAME SYSCRAFT_HTTPS_PROXY SYSCRAFT_REF
    configuration
    check_docker
    perform_rollback
    return 0
  fi

  if [ -n "$installer_update" ]; then
    # An update uses the installed configuration even when invoked with inherited overrides.
    unset SYSCRAFT_PUBLIC_URL SYSCRAFT_ADMIN_EMAIL SYSCRAFT_ADMIN_NAME SYSCRAFT_HTTPS_PROXY SYSCRAFT_REF
    [ -f "$installer_config/install-complete" ] ||
      die 'Finish installing SysCraft before updating.'
  fi
  configuration
  password
  check_disk_space
  check_ports
  check_docker
  if [ -n "$installer_update" ]; then check_update; fi
  command -v tar >/dev/null 2>&1 || die 'Install tar, then retry.'
  command -v gzip >/dev/null 2>&1 || die 'Install gzip, then retry.'
  installer_ref=${SYSCRAFT_REF:-main}
  case "$installer_ref" in ''|-*|/*|*..*|*[!a-zA-Z0-9._/-]*) die 'SYSCRAFT_REF must be a Git branch, tag, or commit.';; esac
  installer_download_ref=$installer_ref
  if [ -n "$installer_update" ]; then
    installer_ref=$installer_update
    installer_download_ref=refs/tags/$installer_update
  fi
  installer_release=$(mktemp -d "$installer_root/releases/release.XXXXXX")
  log "Downloading $installer_repository ($installer_ref)."
  download "https://codeload.github.com/$installer_repository/tar.gz/$installer_download_ref" "$installer_temp/source.tar.gz" || die 'Source download failed. Check repository visibility and the selected ref.'
  verify_checksum "$installer_temp/source.tar.gz"
  tar -xzf "$installer_temp/source.tar.gz" -C "$installer_release" --strip-components=1
  for installer_file in install.sh Dockerfile syscraft ops/production/compose.yaml ops/production/Caddyfile ops/containers/healthcheck.ts; do
    [ -f "$installer_release/$installer_file" ] || die "The archive is missing $installer_file.";
  done
  if [ -n "$installer_update" ]; then
    installer_baseline=apps/console/drizzle/0000_syscraft.sql
    cmp -s "$installer_previous/$installer_baseline" "$installer_release/$installer_baseline" ||
      die 'The release changes the database baseline. Review the release notes for a manual upgrade.'
    installer_console=$(docker compose -f "$installer_previous/ops/production/compose.yaml" ps -q console)
    installer_previous_image=$(docker inspect --format '{{.Image}}' "$installer_console") ||
      die 'Could not identify the running console image.'
    printf '%s\n' "$installer_previous_image" >"$installer_root/rollback-image"
    chmod 600 "$installer_root/rollback-image"
    docker image tag "$installer_previous_image" "syscraft:rollback-previous" >/dev/null 2>&1 || true
    backup_before_upgrade
  fi
  printf '%s\n' "$installer_ref" >"$installer_release/source-ref"
  if [ -n "$installer_update" ]; then
    installer_previous_ref=$(cat "$installer_previous/source-ref" 2>/dev/null || printf 'unknown')
    log 'Building the selected release and waiting for readiness.'
    if ! sh "$installer_release/syscraft" up; then
      record_history update "$installer_previous_ref" "$installer_ref" failed_restored
      restore_runtime || die 'Update failed and the previous runtime could not be restarted. Inspect sudo syscraft logs.'
      die 'Update failed. The previous runtime is running.'
    fi
    record_history update "$installer_previous_ref" "$installer_ref" succeeded
  else
    log 'Building containers, provisioning PostgreSQL and the administrator, and waiting for readiness.'
    printf '%s' "$installer_password" | sh "$installer_release/syscraft" setup
  fi
  unset installer_password
  if [ -L "$installer_root/current" ]; then
    installer_previous=$(readlink "$installer_root/current")
    ln -sfn "$installer_previous" "$installer_root/previous"
  elif [ -e "$installer_root/current" ]; then die "$installer_root/current must be an installer-managed symlink."; fi
  ln -s "$installer_release" "$installer_root/current.next.$$"
  mv -Tf "$installer_root/current.next.$$" "$installer_root/current"
  prune_releases
  launcher
  printf '%s\n' "$installer_ref" >"$installer_config/install-complete"
  log "SysCraft is running. Open $SYSCRAFT_PUBLIC_URL and sign in as $SYSCRAFT_ADMIN_EMAIL."
  if [ "$SYSCRAFT_HTTPS_PROXY" = caddy ]; then
    log 'Caddy obtains the HTTPS certificate automatically; DNS must point here and ports 80/443 must be reachable.'
  else
    log 'Configure your existing HTTPS proxy to forward to 127.0.0.1:3000.'
  fi
  log 'Manage the installation with: sudo syscraft logs | sudo syscraft up | sudo syscraft down'
}

main "$@"
