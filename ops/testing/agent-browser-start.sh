#!/bin/sh
set -eu
/workspace/target/debug/ferrix-agent &
agent=$!
trap 'kill "$agent" 2>/dev/null || true' EXIT INT TERM
socat TCP4-LISTEN:9081,bind=0.0.0.0,reuseaddr,fork UNIX-CONNECT:/var/run/ferrix-e2e-agent/agent.sock &
bridge=$!
trap 'kill "$agent" "$bridge" 2>/dev/null || true; wait || true' EXIT INT TERM
wait "$agent"
