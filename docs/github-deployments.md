# GitHub deployments

SysCraft can deploy public and private repositories using a GitHub App owned by
your account or organization. Personal access tokens are not used.

## Connect your GitHub account

1. Give SysCraft a public HTTPS origin (`BETTER_AUTH_URL`). GitHub must be able to
   reach `/api/github/callback` and `/api/github/webhook` through your reverse proxy.
2. Sign in as an administrator and open **Settings → GitHub App**.
3. Optionally enter an organization name, then choose **Create GitHub App**.
   GitHub asks you to create the private app in that account. The manifest asks
   for read access to contents/metadata and subscribes to push events.
4. Return to SysCraft and choose **Install or manage repository access**. Select
   only the repositories this SysCraft instance should be able to deploy.

SysCraft stores the app private key and webhook secret encrypted in its database.
Keep the existing `BETTER_AUTH_SECRET` and database backups: that secret protects
the encrypted app configuration. All SysCraft administrators can deploy repositories
available to this instance's app. To revoke access, uninstall the app or remove
the repository in GitHub's installation settings.

The app's manifest flow and installation tokens follow GitHub's official docs:
[manifest registration](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
and [installation access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).

## Create a website

Choose **Websites & Domains → Create website**, then select a GitHub website type.
Select the account installation, repository, branch, target server and hostname.

**GitHub · Static build** runs the configured build command in a separate build
image (default `node:24-bookworm-slim`). For example, use `npm ci && npm run build`
with output directory `dist`. The output must contain `index.html`; it is served
by an Nginx container with an index fallback for client-side routing. The build
receives only its checkout, not the GitHub token or the Docker socket.

**GitHub · Docker Compose** reads the selected Compose file from the project
directory. Choose the HTTP service and its internal port. Services may pull images
or build local Dockerfiles. SysCraft replaces names, networks, resource limits and
host port mappings, then connects only the HTTP gateway to the shared proxy.
Only the chosen HTTP service is publicly routed; services communicate privately
on the site's network. Keep SSH/submodules, remote build contexts, Compose includes,
env files, variable interpolation, custom networks, privileged options, hooks,
host namespaces and external volumes out of this initial supported Compose subset.
Use literal service environment values in the file. Repository bind mounts are
read-only; named volumes become persistent host directories. Images declaring data
volumes must have explicit mounts for those destinations.
Data directories initially belong to root; application entrypoints should initialize
the permissions needed by their runtime user. Build contexts and repository bind
mounts resolve relative to the Compose file and must stay within the project directory.

```yaml
services:
  web:
    build: .
    environment:
      NODE_ENV: production
    volumes:
      - uploads:/app/uploads
volumes:
  uploads:
```

The agent runs the trusted controller inside its SysCraft container. Application
commands, Dockerfile builds and services run in separate containers. Runtime
containers have bounded CPU, memory and process counts. Deployment has a bounded
execution time; failed operations require an explicit retry when marked for
intervention. A failed static build preserves the previously running site.

## Storage, updates and removal

| Host path | Purpose |
| --- | --- |
| `/var/lib/syscraft/github-<website-id>/releases/<operation-id>` | Checkouts and build output |
| `/var/lib/syscraft/github-<website-id>/data/<volume-name>` | Compose application data |
| `/var/lib/syscraft/agent/github/<website-id>` | Private controller configuration and resource IDs |

Source releases are retained. Include the data directories in your backup policy
and manage old release retention separately. Normal rebuilds retain named-volume
data. Delete defaults to retaining files and data; purging requires an explicit
selection and acknowledgement. GitHub installation tokens are short-lived,
repository-scoped and used only for checkout. They are encrypted in pending
operation payloads and never returned by the website API or placed in a repository.
If a queued deployment outlives its token, retry it to mint a fresh token.

Enable **Deploy automatically when this branch receives a push** to enqueue a
deployment from signed GitHub push events. SysCraft verifies the signature, matches
installation/repository/branch, and derives an idempotency key per site and delivery.
Pushes received during a busy deployment are persisted and coalesced per website;
the worker deploys the latest branch HEAD when the current operation finishes.
An operation requiring manual intervention still needs an explicit retry.
Otherwise use **Deploy latest commit** on the website page. The page also shows
the last deployed commit and provides start, stop, restart and delete controls.

This release deploys the selected branch's current HEAD, not a historical webhook
commit. It does not create preview environments, deployment checks on GitHub, or
automatic database migrations. Repository access still follows GitHub App policy.

## Verification

Run all checks in containers. `ops/github/test_runner.py` tests the Compose policy;
`ops/github/test_deployment.py` exercises actual builds, HTTP, storage and lifecycle
operations beside a disposable Docker-in-Docker engine with a fixture checkout.
The fixture does not use real GitHub credentials. Real account installation,
private clone and webhook delivery require completing the app setup on a reachable
SysCraft instance.

`sh ops/testing/github.sh` builds the toolchain and runs the real lifecycle suite
against a disposable nested Docker engine, then removes the test containers and
their temporary volumes. It never mounts the host Docker socket into the fixture
controller or changes existing application containers.
