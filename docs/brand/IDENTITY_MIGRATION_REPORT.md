# SysCraft clean-break identity migration

Previous identity: **Ferrix** (`ferrix`, `FERRIX`).

## Scope and initial audit

The initial case-insensitive audit found **1,515 occurrences across 187 files**:
928 lowercase, 510 uppercase and 77 title-case occurrences. The CLI filename was
also branded. [The initial inventory](identity-before.json) records affected
files and occurrence counts without copying credentials or private state.
Tracked and relevant untracked first-party source, hidden configuration,
documentation, scripts, textual assets and lockfiles were inspected. Dependencies,
caches, Git internals, private local state and unrelated binaries were excluded.
No separate abbreviation or alternative hyphenated brand was found; package,
underscore and resource prefixes use the same root spelling.

This is a pre-release clean break. No aliases, compatibility wrappers, identity
migration SQL or old-path fallback were introduced. Existing local databases,
private configuration, Docker resources and user files were not reset or deleted.

## Canonical identity and changes

- Product SysCraft; visual wordmark sysCraft; identifiers syscraft / SYSCRAFT_;
  PascalCase SysCraft and camelCase sysCraft.
- Root workspace `syscraft`; packages `@syscraft/api-contract`, `@syscraft/rust`,
  `@syscraft/typescript-config`;
  Rust crates `syscraft-agent`, `syscraft-core`, `syscraft-database`. The unbranded
  frontend package `web` and functional directory names remain unchanged.
- Renamed root executable `syscraft`; installer management command
  `/usr/local/bin/syscraft`. CLI commands, environment filters, package imports,
  generated artifacts and Rust namespaces use the new identity.
- Docker Compose projects `syscraft-development` / `syscraft-production`, image
  `syscraft:local`, owned-resource labels `io.syscraft.*`, service resource names,
  network/volume prefixes, agent identities and integration guards updated.
- Configuration `/etc/syscraft`, persistent application/service data
  `/var/lib/syscraft/<service>`, runtime sockets `/run/syscraft`. Existing services
  log to container stdout/stderr; no unnecessary file logger or systemd unit was
  added. `/var/log/syscraft` is reserved if file logging is later required.
- PostgreSQL control database `syscraft`, application role `syscraft_control`,
  administrative role `syscraft_cluster_admin`, initialization secrets and test
  databases updated in existing initialization mechanisms. No identity-only
  schema transition migration was added.
- Authentication cookie prefix, browser storage keys, worker globals, config
  namespaces, provisioning metadata, backup tooling, security rules, fixtures,
  health checks, release names and public source URLs updated consistently.
- Bun and Cargo locks regenerated with their package managers. Functional
  routes, schema structure, permissions and authentication security are retained.
- CI project commands run in a development worker beside its own disposable
  Docker daemon. No host Docker socket is mounted in that worker.

## Fresh installation

The canonical repository location is `https://github.com/affeldt28/syscraft`.
The repository owner must publish/rename the upstream repository at that location
before public curl/wget installation can work. No old repository URL fallback is
retained. This implementation does not rename remote repositories.

For a local checkout on a fresh Linux server, configure DNS and HTTPS as described
in [README](../../README.md), then run `sudo sh install.sh`. The installer creates
private directories, builds containers, initializes PostgreSQL, provisions the
administrator, starts the agent/console and waits for health checks. Use
`sudo syscraft logs`, `sudo syscraft up` and `sudo syscraft down` afterward.
Use only `SYSCRAFT_*` settings. Development uses `sh syscraft dev`.

Previous development state requires a deliberate fresh installation; the installer
does not migrate or delete it. Old private local directories remain excluded from
Git and Docker build contexts, preventing accidental secret inclusion.

## Regression prevention and final audit

`ops/brand/check_identity.py` scans source filenames and text case-insensitively,
excluding dependency/build caches and private runtime data. It is wired into
`bun run check`, exposed as `bun run check:identity`, and executed by CI. Exceptions
are exact lines, not broad file-level exclusions: the initial audit record, this
report's previous-identity line, and two ignore rules protecting private local
state. Required font/icon license and attribution files remain intact.

Final counts and validation results are recorded below.

## Executed validation and fresh-install evidence

All project commands ran inside Linux containers. Test engines used disposable
volumes and their own Docker sockets; no host Docker socket or existing service
data was mounted into test workers. The real installer itself ran inside a
fixture container, with host orchestration limited to Docker CLI calls.

Executed checks:

- Frozen Bun installation and workspace linking: 513 locked packages, including
  `@syscraft/typescript-config`; no third-party dependency upgrades retained.
- Cargo workspace resolution, 64 unit/integration tests in the ordinary suite,
  Rust formatting and Clippy with warnings denied. Seven service-dependent tests
  are ignored by the ordinary suite and exercised with fixtures separately.
- Frontend production client/server build, TypeScript checking, repository lint,
  101 unit tests across 37 files, and five brand asset contracts.
- Six installer tests, including repeat installation, refusal boundaries,
  configuration treated as data, wget fallback and Docker package setup.
- Production container image build and real fresh installation: PostgreSQL
  initialization, least-privilege control role, administrator creation, agent,
  console and HTTPS readiness, repeat installation retaining secrets/data and
  clean teardown. Source download used a local checkout archive fixture and an
  independently built production image; public DNS/certificate issuance was not
  asserted.
- Eleven standard Chromium browser tests: login, the `syscraft.session_token`
  cookie, all five widths in both themes, persisted/system theme behavior,
  full/collapsed branding and container management. Two specialized database/
  WordPress cases require their separate real-service fixture.
- Real Docker API and lifecycle checks; real WordPress hosting lifecycle; two
  GitHub deployment cases with local checkout fixtures; native PostgreSQL/MariaDB
  authentication and verified TLS.
- Local encrypted backup/restore and HTTPS S3 backup/restore, each passed with
  checksum-verified official Restic/MinIO tools. The earlier S3 hang was a fixture
  stderr backpressure deadlock during OpenSSL key generation; draining that pipe
  resolved it. Tool decompression now uses the existing Python standard library,
  avoiding reliance on an absent system bzip2 executable in minimal containers.

The raw hosting fixture now verifies the pinned Traefik image against its real
immutable image ID as well as the tag. This corrects a test-only tag-versus-digest
assumption without changing the application's image/API contract.

Final source audit: **10 deliberate historical/private-state occurrences;
zero unintended occurrences or filenames**. The ten are five occurrences in the
initial inventory, three in this report's identity declaration and one in each
private-state ignore rule. The checker uses exact line-content exceptions
(indentation independent), not broad file exceptions. Negative probes verified
that unexpected old-name text and filenames fail the check.

### External publication limitation

A read-only HTTP check of the canonical installer URL returned **404** during this
review. The repository owner must publish or rename the upstream repository to
`affeldt28/syscraft` before the documented public curl/wget commands can succeed.
No remote repository was changed and no old URL fallback was added. The local
checkout installation above succeeded independently of that publication step.
Git history and existing user Docker resources/private development state were
preserved. The local checkout directory name is outside the tracked project and
was not renamed.

## Final results

| Validation | Result |
| --- | --- |
| Final source and production-image identity audits | 0 unintended references; 10 exact documented occurrences |
| Frozen dependency installation | Passed; third-party resolutions retained |
| Production Vite client/server and Docker image builds | Passed |
| TypeScript / Biome / Rust formatting / strict Clippy | Passed |
| Console unit suite | 101 passed across 37 files |
| Ordinary Rust workspace suite | 64 passed; 7 fixture-dependent ignored here |
| Separate ignored Rust service cases | All 7 passed: managed databases 2, security 2, native TLS 1, backup/restore 2 |
| Brand asset contracts / installer unit cases | 5 / 6 passed |
| Real fresh installer | Passed startup, schema initialization, admin provisioning, HTTPS health, repeat install and teardown |
| Docker API / real lifecycle / WordPress hosting | Passed |
| GitHub deployment fixture | 2 passed |
| Standard Chromium browser suite | 11 passed; 2 service-specific cases skipped in this run |
| Specialized WordPress browser case | Passed in 1.5 minutes with fresh database |
| Specialized PostgreSQL browser case | Passed in 49.3 seconds with fresh database |
| CI/Compose YAML and orchestration shell syntax | Parsed successfully |

The managed-database test initially ran after the raw hosting scenario, which
intentionally retains its shared proxy and database. That shared-fixture run
returned a conflict. Clearing only the labeled disposable daemon's containers
and rerunning with fresh fixture boundaries produced **2 passed**. Production
ownership/security checks were not loosened. Specialized browser scenarios also
ran separately with fresh databases; no claim is made that a combined fixture
run or the complete GitHub-hosted CI workflow was executed.

The source and theme changes retain the previous visual audit evidence in
`review/`. Current browser regressions revalidated all requested widths and both
themes after the internal rename. Accessibility certification and broader browser
engine coverage remain outside this migration; no new conformance claim is made.

### Reproduction

Use the development container for repository commands:

```sh
bun install --frozen-lockfile
bun run check
bun run --filter web check-types
bun run --filter web test --maxWorkers=1
bun run --filter web build
cargo fmt --all -- --check
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
python3 ops/brand/verify_assets.py -v
```

From the host, `sh syscraft check` performs container orchestration for the
repository check. The existing `ops/testing/install.sh`, `github.sh`,
`database-instances.sh` and `security.sh` provision disposable integration
fixtures; native/backup/browser commands must run inside their test worker.
The CI helper explicitly copies the built source and dependencies into its
shared workspace volume because `--volumes-from` does not seed that volume.
It shares only its dedicated test daemon's socket, never the host socket.

No compatibility mechanism, identity transition migration, remote publication,
Git commit or host installation was performed. Only task-owned test containers,
volumes and temporary images are removed during cleanup. Existing local/private
data and user Docker resources remain untouched.
