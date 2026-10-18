# Production database deployment

Ferrix owns a default PostgreSQL instance in production. Deployment creates that
instance, the dedicated `ferrix` control-plane database, a restricted `ferrix_control`
login, migrations, administrator account and runtime secrets. Development continues
to use PGlite and needs no Docker database.

The same PostgreSQL **instance** can later host website/application databases.
Ferrix's control-plane database and credentials are never shared with hosted apps.
Each hosted application must eventually receive its own database, role and grants.
Creating those databases remains a future, explicitly authorized provisioning feature;
the existing live web application still exposes no infrastructure mutations.

## Deployment setup

On the intended deployment host, install Bun and Docker/Compose, and prepare an HTTPS
origin/reverse proxy. From the repository checkout:

```sh
bun install
export FERRIX_PUBLIC_URL=https://panel.example.com
export FERRIX_ADMIN_EMAIL=your-administrator-email
export FERRIX_ADMIN_NAME='Your name'
read -s 'ferrix_password?Choose the initial administrator password (12+ characters): '
printf '%s' "$ferrix_password" | bun run deploy:setup
unset ferrix_password
```

`deploy:setup` performs the database portion of deployment:

1. Generates independent private database-administrator, application-database,
   authentication and agent secrets in ignored `.ferrix/production`.
2. Starts the `ferrix-production` Compose project's persistent PostgreSQL instance
   and waits for health. Its port is bound to loopback only (5432 by default;
   override using `FERRIX_POSTGRES_PORT`). It never selects an existing external database.
3. Creates the `ferrix_control` role with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`
   and its dedicated `ferrix` database. Public database access is revoked.
4. Runs the reviewed Drizzle migrations as an explicit deployment step.
5. Creates the initial administrator only if no user exists, using the password
   from standard input. On subsequent deployments it preserves existing users.
6. Writes private `app.env`, `agent.env` and a non-secret managed-database descriptor.

Start your deployed web and agent services using the generated environment files.
The web environment contains only the restricted database login. The PostgreSQL
cluster-administrator password is passed to the database container as a secret;
it is never supplied to the web process. The agent socket defaults to
`/run/ferrix/agent.sock`; create its private runtime directory and use the service
account/transport configuration described in the backend guide.

This command sets up the database and application configuration; it does not install
an HTTPS proxy, service-manager units, certificates, or website software. Production
service packaging remains deployment-specific.

## Restart and upgrade behavior

The named volume stores PostgreSQL data independently from containers. Rerunning the
setup preserves generated secrets, creates missing database objects, and applies new
migrations. Neither normal web startup nor container restart runs migrations.
Review generated migration SQL and take database backups before upgrades. Never
remove the production volume or regenerate its secrets as an upgrade procedure.
An interrupted deployment may be retried; it does not drop databases or reset passwords.
Keep `.ferrix/production` backed up securely alongside PostgreSQL recovery material.

`ops/production/compose.yaml` is separate from the optional legacy development
Compose configuration. Never use `docker compose down --volumes` for a production
upgrade. A failed setup stops before declaring deployment ready and leaves data intact.

## Future hosted databases

Future provisioning will create logical databases and isolated application users on
this managed instance. It must not start another PostgreSQL container per website,
reuse `ferrix_control`, grant access to the `ferrix` database, or put cluster-administrator
credentials in browser-facing configuration. Privileged provisioning credentials must
remain in a separately authorized deployment/agent boundary, not the routine web runtime.

The Compose image uses the [official PostgreSQL image's secret-file and persistent-volume conventions](https://github.com/docker-library/docs/blob/master/postgres/README.md).

The production agent now persists Docker ownership and operation receipts in
`FERRIX_AGENT_STATE` (default `/var/lib/ferrix/agent/operations.json`). Provision its private
parent directory for the agent account and retain it across deployments/reboots. Probe
`/ready` to start/recover the PostgreSQL operation worker. See
[Docker management](docker-management.md) before enabling changes on a server.
