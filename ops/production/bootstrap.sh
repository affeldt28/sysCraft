#!/bin/sh
# Deployment-only: runtime Ferrix never receives cluster-administrator credentials.
set -eu
IFS= read -r FERRIX_APPLICATION_PASSWORD
case "$FERRIX_APPLICATION_PASSWORD" in *[!a-f0-9]*|'') exit 1;; esac
[ "${#FERRIX_APPLICATION_PASSWORD}" -eq 64 ] || exit 1
export FERRIX_APPLICATION_PASSWORD
psql --username ferrix_cluster_admin --dbname postgres --set ON_ERROR_STOP=1 <<'SQL'
\getenv application_password FERRIX_APPLICATION_PASSWORD
SELECT format('CREATE ROLE ferrix_control LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', :'application_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ferrix_control')
\gexec
SELECT 'CREATE DATABASE ferrix OWNER ferrix_control'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ferrix')
\gexec
REVOKE ALL ON DATABASE ferrix FROM PUBLIC;
\connect ferrix
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO ferrix_control;
SQL
unset FERRIX_APPLICATION_PASSWORD
