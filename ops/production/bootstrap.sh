#!/bin/sh
# Deployment-only: runtime SysCraft never receives cluster-administrator credentials.
set -eu
IFS= read -r SYSCRAFT_APPLICATION_PASSWORD
case "$SYSCRAFT_APPLICATION_PASSWORD" in *[!a-f0-9]*|'') exit 1;; esac
[ "${#SYSCRAFT_APPLICATION_PASSWORD}" -eq 64 ] || exit 1
export SYSCRAFT_APPLICATION_PASSWORD
psql --username syscraft_cluster_admin --dbname postgres --set ON_ERROR_STOP=1 <<'SQL'
\getenv application_password SYSCRAFT_APPLICATION_PASSWORD
SELECT format('CREATE ROLE syscraft_control LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', :'application_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'syscraft_control')
\gexec
SELECT 'CREATE DATABASE syscraft OWNER syscraft_control'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'syscraft')
\gexec
REVOKE ALL ON DATABASE syscraft FROM PUBLIC;
\connect syscraft
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO syscraft_control;
SQL
unset SYSCRAFT_APPLICATION_PASSWORD
