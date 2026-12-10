#!/bin/sh
# Uninstall the native SysCraft Linux systemd agent while preserving host data by default.
set -eu

PURGE=0
if [ "${1:-}" = "--purge" ]; then
  PURGE=1
fi

[ "$(id -u)" = 0 ] || { printf '%s\n' '[syscraft-agent] Run as root.' >&2; exit 1; }

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl stop syscraft-agent.service 2>/dev/null || true
  systemctl disable syscraft-agent.service 2>/dev/null || true
fi

rm -f /etc/systemd/system/syscraft-agent.service
rm -f /usr/local/libexec/syscraft/syscraft-agent /usr/local/libexec/syscraft/syscraft-agent.previous
rmdir /usr/local/libexec/syscraft 2>/dev/null || true
rm -f /run/syscraft/agent.sock

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl daemon-reload
fi

if [ "$PURGE" = 1 ]; then
  rm -rf /var/lib/syscraft/agent /etc/syscraft/agent.env /etc/syscraft/agent-token
fi

printf '%s\n' '[syscraft-agent] Agent uninstalled. Hosted Docker workloads and unrelated resources were not modified.'
