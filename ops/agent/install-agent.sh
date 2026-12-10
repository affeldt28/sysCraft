#!/bin/sh
# SysCraft native Linux agent installer (systemd service).
# Does not modify unrelated Docker containers, volumes, or networks.
set +x
set -eu
umask 077

AGENT_BIN_DIR=/usr/local/libexec/syscraft
AGENT_BIN_PATH="$AGENT_BIN_DIR/syscraft-agent"
AGENT_STATE_DIR=/var/lib/syscraft/agent
AGENT_BACKUP_DIR=/var/lib/syscraft/backups
AGENT_RUN_DIR=/run/syscraft
AGENT_CONFIG_DIR=/etc/syscraft
AGENT_UNIT_PATH=/etc/systemd/system/syscraft-agent.service
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TMP_DIR=''

log() { printf '%s\n' "[syscraft-agent] $*"; }
die() { printf '%s\n' "[syscraft-agent] $*" >&2; exit 1; }
cleanup() {
  if [ -n "$TMP_DIR" ]; then rm -rf -- "$TMP_DIR"; fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: sudo sh install-agent.sh [options]
  --version <tag>               Release tag (e.g. v1.0.0) when downloading from GitHub
  --binary <path>               Local syscraft-agent binary to install instead of downloading
  --sha256 <hex>                Expected SHA-256 checksum (required with --binary)
  --public-key <path>           Optional Ed25519 PEM public key to verify release signature
  --control-plane-url <url>     Control plane HTTPS URL (for outbound enrollment)
  --enrollment-token <token>    One-time 64-hex enrollment token
  --no-systemd                  Install files without invoking systemctl
  -h, --help                    Show this help message
EOF
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
      --retry 3 --connect-timeout 15 --max-time 300 "$1" --output "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget --quiet --https-only --timeout=300 --tries=3 --output-document="$2" "$1"
  else
    die 'Install curl or wget first.'
  fi
}

VERSION=''
LOCAL_BINARY=''
EXPECTED_SHA256=''
PUBLIC_KEY=''
CONTROL_PLANE_URL=${SYSCRAFT_CONTROL_PLANE_URL:-}
ENROLLMENT_TOKEN=${SYSCRAFT_ENROLLMENT_TOKEN:-}
NO_SYSTEMD=0
REPO=${SYSCRAFT_RELEASE_REPO:-affeldt28/syscraft}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) VERSION=${2:-}; shift 2;;
    --binary) LOCAL_BINARY=${2:-}; shift 2;;
    --sha256) EXPECTED_SHA256=${2:-}; shift 2;;
    --public-key) PUBLIC_KEY=${2:-}; shift 2;;
    --control-plane-url) CONTROL_PLANE_URL=${2:-}; shift 2;;
    --enrollment-token) ENROLLMENT_TOKEN=${2:-}; shift 2;;
    --no-systemd) NO_SYSTEMD=1; shift;;
    -h|--help) usage; exit 0;;
    *) die "Unknown argument: $1";;
  esac
done

[ "$(uname -s)" = Linux ] || die 'SysCraft agent installation supports Linux only.'
[ "$(id -u)" = 0 ] || die 'Run the agent installer as root.'
ARCH_RAW=$(uname -m)
case "$ARCH_RAW" in
  x86_64|amd64) ARCH=x86_64;;
  aarch64|arm64) ARCH=aarch64;;
  *) die "Unsupported architecture: $ARCH_RAW (supported: x86_64, aarch64)";;
esac

command -v sha256sum >/dev/null 2>&1 || die 'sha256sum is required.'

TMP_DIR=$(mktemp -d /tmp/syscraft-agent-install.XXXXXX)
STAGED_BIN="$TMP_DIR/syscraft-agent"

if [ -n "$LOCAL_BINARY" ]; then
  [ -f "$LOCAL_BINARY" ] || die "Binary not found: $LOCAL_BINARY"
  [ -n "$EXPECTED_SHA256" ] || die '--sha256 is required when installing from --binary.'
  printf '%s\n' "$EXPECTED_SHA256" | grep -Eq '^[a-f0-9]{64}$' || die '--sha256 must be 64 lowercase hex characters.'
  ACTUAL_SHA=$(sha256sum "$LOCAL_BINARY" | awk '{print $1}')
  [ "$ACTUAL_SHA" = "$EXPECTED_SHA256" ] || die "SHA-256 mismatch for $LOCAL_BINARY."
  cp "$LOCAL_BINARY" "$STAGED_BIN"
else
  [ -n "$VERSION" ] || die 'Specify --version <release-tag> or --binary <path> --sha256 <hex>.'
  printf '%s\n' "$VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || die 'Invalid release tag.'
  TARBALL="syscraft-agent-${VERSION}-linux-${ARCH}.tar.gz"
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  log "Downloading ${TARBALL} and SHA256SUMS from ${REPO} (${VERSION})."
  download "${BASE_URL}/SHA256SUMS" "$TMP_DIR/SHA256SUMS"
  download "${BASE_URL}/${TARBALL}" "$TMP_DIR/${TARBALL}"
  EXPECTED=$(awk -v f="$TARBALL" '$2 == f || $2 == ("*" f) { print $1; exit }' "$TMP_DIR/SHA256SUMS")
  [ -n "$EXPECTED" ] || die "No checksum entry for $TARBALL in SHA256SUMS."
  ACTUAL=$(sha256sum "$TMP_DIR/${TARBALL}" | awk '{print $1}')
  [ "$ACTUAL" = "$EXPECTED" ] || die "Checksum verification failed for ${TARBALL}."
  if [ -n "$PUBLIC_KEY" ]; then
    command -v openssl >/dev/null 2>&1 || die 'openssl is required for signature verification.'
    download "${BASE_URL}/SHA256SUMS.sig" "$TMP_DIR/SHA256SUMS.sig"
    openssl pkeyutl -verify -pubin -inkey "$PUBLIC_KEY" -rawin -in "$TMP_DIR/SHA256SUMS" -sigfile "$TMP_DIR/SHA256SUMS.sig" ||
      die 'Ed25519 signature verification failed for SHA256SUMS.'
  fi
  tar -xzf "$TMP_DIR/${TARBALL}" -C "$TMP_DIR"
  [ -f "$TMP_DIR/syscraft-agent" ] || die 'Release archive did not contain syscraft-agent.'
fi

chmod 0755 "$STAGED_BIN"
VERSION_OUT=$("$STAGED_BIN" --version 2>/dev/null) || die 'Staged syscraft-agent binary failed --version check.'
log "Verified binary: $VERSION_OUT"

for dir in /var/lib/syscraft "$AGENT_STATE_DIR" "$AGENT_BACKUP_DIR" "$AGENT_RUN_DIR" "$AGENT_CONFIG_DIR"; do
  [ ! -L "$dir" ] || die "Refusing symlink at $dir."
  mkdir -p "$dir"
  chmod 0700 "$dir"
done
mkdir -p "$AGENT_BIN_DIR"
chmod 0755 "$AGENT_BIN_DIR"

if [ -f "$AGENT_BIN_PATH" ]; then
  cp "$AGENT_BIN_PATH" "${AGENT_BIN_PATH}.previous"
  chmod 0755 "${AGENT_BIN_PATH}.previous"
fi
install -m 0755 "$STAGED_BIN" "${AGENT_BIN_PATH}.next"
mv -f "${AGENT_BIN_PATH}.next" "$AGENT_BIN_PATH"

if [ ! -f "$AGENT_CONFIG_DIR/agent-token" ]; then
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32 >"$AGENT_CONFIG_DIR/agent-token"
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n' >"$AGENT_CONFIG_DIR/agent-token"
    printf '\n' >>"$AGENT_CONFIG_DIR/agent-token"
  fi
  chmod 0600 "$AGENT_CONFIG_DIR/agent-token"
fi
AGENT_TOKEN=$(tr -d '\r\n' <"$AGENT_CONFIG_DIR/agent-token")

{
  printf 'SYSCRAFT_AGENT_SOCKET="/run/syscraft/agent.sock"\n'
  printf 'SYSCRAFT_AGENT_STATE="/var/lib/syscraft/agent/operations.json"\n'
  printf 'SYSCRAFT_AGENT_CREDENTIALS="/var/lib/syscraft/agent/remote-credentials.json"\n'
  printf 'SYSCRAFT_VOLUME_ROOT="/var/lib/syscraft"\n'
  printf 'SYSCRAFT_BACKUP_ROOT="/var/lib/syscraft/backups"\n'
  printf 'SYSCRAFT_AGENT_BINARY_PATH="%s"\n' "$AGENT_BIN_PATH"
  printf 'SYSCRAFT_AGENT_AUTO_RESTART="1"\n'
  printf 'SYSCRAFT_AGENT_TOKEN="%s"\n' "$AGENT_TOKEN"
  printf 'SYSCRAFT_AGENT_ID="syscraft-local"\n'
  printf 'RUST_LOG="info"\n'
  if [ -n "$CONTROL_PLANE_URL" ]; then
    printf 'SYSCRAFT_CONTROL_PLANE_URL="%s"\n' "$CONTROL_PLANE_URL"
  fi
  if [ -n "$ENROLLMENT_TOKEN" ]; then
    printf 'SYSCRAFT_ENROLLMENT_TOKEN="%s"\n' "$ENROLLMENT_TOKEN"
  fi
} >"$TMP_DIR/agent.env"
install -m 0600 "$TMP_DIR/agent.env" "$AGENT_CONFIG_DIR/agent.env"

UNIT_SOURCE="$SCRIPT_DIR/syscraft-agent.service"
[ -f "$UNIT_SOURCE" ] || UNIT_SOURCE="$TMP_DIR/syscraft-agent.service"
[ -f "$UNIT_SOURCE" ] || die 'Missing syscraft-agent.service unit template.'
install -m 0644 "$UNIT_SOURCE" "$AGENT_UNIT_PATH"

if [ "$NO_SYSTEMD" = 0 ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  systemctl enable --now syscraft-agent.service
  log 'syscraft-agent systemd service enabled and started.'
else
  log 'Installed syscraft-agent binary, /etc/syscraft/agent.env (0600), and systemd unit.'
fi
