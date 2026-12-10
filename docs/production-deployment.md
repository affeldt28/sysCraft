# Container deployment

For a server without a checkout, use the downloadable `install.sh` and the
[README installation routine](../README.md#install-on-a-server). It creates data
directories, downloads the source, prepares Docker on Ubuntu/Debian, provisions the
database and administrator, and waits for the containers to become healthy.
The installer also enables the optional Caddy HTTPS profile by default.

Install Docker Engine and Docker Compose on the deployment host. Bun, Node and
Rust run inside the image; do not install or launch them on the host for SysCraft.
The host shell launcher invokes Docker only.

From the checkout, configure the public HTTPS origin and initial administrator:

```sh
export SYSCRAFT_PUBLIC_URL=https://panel.example.com
export SYSCRAFT_ADMIN_EMAIL=admin@example.com
export SYSCRAFT_ADMIN_NAME='Administrator'
read -s 'syscraft_password?Initial administrator password (12+ characters): '
printf '%s' "$syscraft_password" | sh syscraft setup
unset syscraft_password
```

Setup builds the production image, creates private secrets, starts PostgreSQL,
provisions the restricted control-plane database, applies migrations, creates the
first administrator and starts the console and agent. All executable application,
build and migration code runs in containers. Configure your HTTPS reverse proxy
to forward to `127.0.0.1:3000`. PostgreSQL is accessible only on the Compose network.
The console receives only its application environment file, not database admin secrets.

| Host directory | Contents |
| --- | --- |
| `/etc/syscraft` | Private production secrets and environment files (`0700`) |
| `/var/lib/syscraft/postgres` | PostgreSQL cluster data |
| `/var/lib/syscraft/agent` | Agent operation journal, persisted remote credentials (`0600`), and update staging |
| `/var/lib/syscraft/caddy` | Caddy HTTPS certificates and proxy state |
| `/var/lib/syscraft/console` | Console operational metadata |
| `/var/lib/syscraft/installer` | Source release history (`current`, `previous`, `upgrade-history.jsonl`) |
| `/var/lib/syscraft/backups` | Backup repositories |
| `/var/lib/syscraft/<managed-volume-name>` | Managed website files, databases, proxy and security data |
| `/run/syscraft` | Transient private agent Unix socket (`agent.sock`, mode `0700`) |

The agent mounts `/var/lib/syscraft` at the identical container path because Docker bind
sources refer to the host filesystem. Newly created managed Docker volumes use
the local driver's bind option, keeping their ownership labels and existing volume
API while storing their contents in the directory above. Removing a Docker volume
record leaves its host directory intact; delete retained files separately only
when you intend to destroy the data. Existing named volumes are **not migrated**
automatically: back them up and migrate them before switching an existing installation.

The agent alone has the host Docker socket in production. It therefore retains
privileged Docker management access. System metrics describe the agent's container
namespace; this packaging does not install a host metrics process.

Use `sh syscraft logs`, `sh syscraft down`, and `sh syscraft up` for normal operations.
Rerun `sh syscraft setup` for repeat setup when the schema is unchanged; secrets
and existing users are preserved. Pre-release schema changes replace a single
fresh-install baseline and require a deliberately selected fresh database, with
no automatic reset or upgrade chain. Back up `/var/lib/syscraft` securely before changes, including secrets
and database recovery material. Stopping or rebuilding containers preserves these
bind mounts. Do not replace existing database directories with empty directories.

Development uses `sh syscraft dev` (Compose Watch). Source is copied/synchronized
into the container; dependencies and build caches stay inside its writable layer.
Development runtime files live in the checkout's ignored `.sysCraft/` directory.
Docker Desktop must allow sharing the checkout for development and
`/var/lib/syscraft` for production.
For checks use `sh syscraft lint`, `sh syscraft check-types`, `sh syscraft test`, or
`sh syscraft build`. Existing direct Bun/Cargo scripts are internal container commands.

For a checkout-based installation, set `SYSCRAFT_HTTPS_PROXY=caddy` before setup to
enable the containerized panel HTTPS proxy. Otherwise the default is an external
HTTPS proxy forwarding to `127.0.0.1:3000`. Caddy stores certificates and state in
`/var/lib/syscraft/caddy`; it needs the configured hostname pointing at this server and
ports 80/443 available. It does not replace the managed website routing service.

Automatic Docker package setup follows Docker's official
[Ubuntu](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository)
and [Debian](https://docs.docker.com/engine/install/debian/#install-using-the-apt-repository)
instructions. Existing Docker packages, daemon configuration, volumes and other
application containers are preserved. Conflicting package installations require
operator resolution rather than automatic removal.

Validate the installer from a checkout with `sh ops/testing/install.sh`. This builds
the production image and runs fresh/repeat installation, HTTPS readiness and
shutdown checks against a privileged, disposable Docker-in-Docker daemon. It
publishes no host ports and uses temporary Docker volumes rather than the host's
`/var/lib/syscraft`. Downloads use a local source archive; image builds are checked
separately before the installation flow. All test code runs in containers.

For multi-server deployments, see [fleet management](fleet-management.md), [operations and upgrades](operations-and-upgrades.md), and [configuration reference](configuration-reference.md) for agent-initiated outbound enrollment (`SYSCRAFT_CONTROL_PLANE_URL`, `SYSCRAFT_ENROLLMENT_TOKEN`), native systemd agent installation (`ops/agent/install-agent.sh`), signed agent release verification (`SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY` / `SYSCRAFT_AGENT_RELEASE_SIGNING_KEY`), and the method-restricted private mTLS nginx gateway (`ops/agent-gateway.nginx.conf`).
