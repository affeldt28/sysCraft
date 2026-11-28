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

main() {
  installer_update=''
  case "${1:-}" in
    -h|--help) printf '%s\n' 'Usage: sudo sh install.sh [--non-interactive]' 'Variables: SYSCRAFT_REF (main), SYSCRAFT_PUBLIC_URL, SYSCRAFT_ADMIN_EMAIL, SYSCRAFT_ADMIN_NAME,' 'SYSCRAFT_ADMIN_PASSWORD_FILE, SYSCRAFT_HTTPS_PROXY (caddy|external), SYSCRAFT_INSTALL_DOCKER (1|0).'; return;;
    --update)
      [ "$#" = 2 ] && printf '%s\n' "$2" | grep -Eq '^v?(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})$' ||
        die 'Usage: sudo syscraft update <release-tag>'
      case "$2" in *[!v0-9.]*) die 'Invalid release tag.';; esac
      installer_update=$2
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
  if [ -n "$installer_update" ]; then
    # An update uses the installed configuration even when invoked with inherited overrides.
    unset SYSCRAFT_PUBLIC_URL SYSCRAFT_ADMIN_EMAIL SYSCRAFT_ADMIN_NAME SYSCRAFT_HTTPS_PROXY SYSCRAFT_REF
    [ -f "$installer_config/install-complete" ] ||
      die 'Finish installing SysCraft before updating.'
  fi
  configuration
  password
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
  fi
  printf '%s\n' "$installer_ref" >"$installer_release/source-ref"
  if [ -n "$installer_update" ]; then
    log 'Building the selected release and waiting for readiness.'
    if ! sh "$installer_release/syscraft" up; then
      restore_runtime || die 'Update failed and the previous runtime could not be restarted. Inspect sudo syscraft logs.'
      die 'Update failed. The previous runtime is running.'
    fi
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
