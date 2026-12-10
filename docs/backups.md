# Backup and disaster recovery

Phase 8 uses the existing PostgreSQL operation queue and Rust agent. Restic owns the encrypted repository format, authenticated encryption, snapshot indexing and deduplication. A repository is never considered application-recoverable merely because a command exits successfully.

## Repository boundary

Install an official Restic 0.19.1 executable at `/usr/bin/restic`, or configure the absolute agent-side `SYSCRAFT_RESTIC_BIN` path. Group/world-writable executables are rejected. The agent restricts commands and arguments, clears inherited environments, applies deadlines, bounds retained output and never returns raw process stderr. Repository passwords are supplied through private credential files; S3 keys use a restricted child environment. No shell interprets caller inputs.

`SYSCRAFT_BACKUP_ROOT` names an agent-owned private directory, normally `/var/lib/syscraft/backups`. Local repository locations are generated from UUIDs inside that directory. The API never accepts arbitrary host paths. Symlink ancestors and broadly readable repository roots are rejected. Temporary workspaces and password files are private and removed on completion or cancellation. Filesystem repository locks coordinate SysCraft processes; Restic's own locks remain enabled. SysCraft does not run automatic `unlock`.

S3 destinations require HTTPS without embedded credentials, queries or endpoint paths. A repository receives an agent-identity and UUID namespace. Provider credentials should be limited to that prefix. An existing repository registration binds the destination, server identity and repository password; authenticated repository identifiers are pinned after initialization. Object immutability can prevent Restic's delete/prune operations; validate provider semantics before enabling maintenance.

## Secrets and recovery materials

Repository passwords are generated randomly. Storage keys and passwords use the existing authenticated encryption mechanism and configured database encryption key ring, with subject/purpose checks. Ordinary repository and operation DTOs must exclude encrypted secret envelopes and plaintext credentials.

Keep recovery materials outside SysCraft: the repository password, destination/prefix and storage credentials, SysCraft secret encryption keys (including previous keys), authentication secret, and compatible application/agent versions. A key stored only inside a lost control plane is not a recovery plan. Local repositories alone do not protect against loss of the server.

## Ownership and verification

Every SysCraft snapshot carries repository, resource, policy and run tags. Retention previews select all three ownership tags using AND semantics. Short IDs and `latest` are rejected for restoration. On a snapshot details page, **Verify snapshot files** queues an administrator-only job. It restores the selected snapshot to a private temporary workspace, checks Restic checksums, validates the source and agent identity from the manifest, and verifies the expected payload files. The attempt records file verification separately from snapshot and application verification.

Verification levels are `not_verified`, `metadata_verified`, `repository_checked`, `restore_tested` and `verification_failed`. A repository check is distinct from an application test restore. No PITR, recovery-chain protection or application-consistent physical database backup is implied by a filesystem snapshot.

File verification validates the restored tar archive for Docker volumes and
WordPress sites. For WordPress, it also checks that the archive contains the
configuration and core entry files as regular files.

## Isolated verification

The Rust `backup_repository` integration test initializes a fresh encrypted local repository, captures files, checks integrity, restores and verifies their contents, rejects foreign policy selection and incorrect credentials, and checks workspace cleanup. It requires `SYSCRAFT_RESTIC_BIN` and runs with `cargo test -p syscraft-agent --test backup_repository -- --ignored`. Never point tests at existing repositories.

The fresh-install baseline defines storage destinations, private secret records, repositories, policies, runs, snapshots, restores and retention reviews. File verification and database restoration use the existing snapshot and restore records. PostgreSQL/PGlite tests enforce cross-server repository constraints.

References: [Restic repository setup](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html), [scripting and JSON output](https://restic.readthedocs.io/en/stable/075_scripting.html), [forget versus prune](https://restic.readthedocs.io/en/stable/060_forget.html).

## Repository operations and recovery export

Initialization, inspection, statistics, integrity checks and retention previews use signed `backup_operation` requests through the existing infrastructure operation endpoint. Admission is idempotent and repositories are serialized across queued work. Credential envelopes and transient keys are removed from public DTOs and completed operation payloads. Failed/interrupted operations remain explicit and are not blindly replayed.

Recovery-key export is a dedicated administrator-only POST requiring the repository name, with an audit event. The export identifies the agent, generated S3 namespace, relative local repository directory and authenticated repository identifier, plus sensitive repository/storage credentials. Store it offline and separately from the SysCraft encryption key ring. Never include this export in ordinary application logs or screenshots.

`CI=true bun ops/testing/backup-storage.ts` starts a fresh loopback-only MinIO server with a temporary certificate, verifies HTTPS, initializes a namespaced S3 repository, creates an encrypted snapshot and validates an actual file restore and full repository check. Supply absolute `SYSCRAFT_TEST_MINIO_BIN` and `SYSCRAFT_RESTIC_BIN` paths. Test tools can be checksum-verified into `SYSCRAFT_TEST_BACKUP_TOOLS` using `bun ops/testing/install-backup-tools.ts`; no global installation or existing bucket is used. MinIO here is an isolated compatibility fixture, not a recommendation to deploy an archived community release in production.

## Resource capture and schedules

The live backup screens manage repositories and policies, queue manual captures, and show persisted runs and snapshots. Administrator-only policies select an owned resource on the repository's server. Five-field numeric cron uses an explicit IANA timezone: missing daylight-saving minutes are skipped; repeated minutes have distinct UTC windows. Restart catch-up admits at most one outstanding window per policy. Busy servers produce explicit skipped runs. The worker starts with the server, independently of a browser session.

Database capture uses engine-matched helper images and temporary readers. PostgreSQL dumps use the custom format without ownership or ACL restoration; MariaDB uses a single transaction and refuses non-InnoDB tables. WordPress capture requires its managed database association and combines files with a logical database dump. Offline website/volume capture stops only verified, managed writers and resumes those writers before repository upload. Online capture is explicitly best effort. Managed database volumes cannot be captured as ordinary volumes.

Archives reject escaping paths and links, hard links, device entries and privileged modes. Temporary data and child output are bounded. Cleanup intents persist in the agent journal, including temporary readers, helpers and stopped writers. Recovery finishes any recorded stop before resuming its writer. Completed operations persist verification and terminal status together, so resubmitting the same operation after an agent restart returns the stored receipt. Unresolved crash cleanup still needs operator reconciliation. Failed captures are never automatically replayed.

### Restore a logical database into a new database

From a database snapshot, select a ready managed instance of the same engine on
the repository's server and enter an unused database name. SysCraft reserves
the new database and account, validates the snapshot manifest and available
workspace capacity, then imports the dump under the new database account.
System and provisioning credentials are limited to creating the target
and never used to run the dump. The agent authenticates with the new account
and reads the restored tables before the console marks the database ready.

MariaDB routine capture uses database-scoped definition access. During
restore, supported dump headers bind archived definers to the new scoped
account. The agent checks that a dump containing routines restored them.
It restores scheduled events in the disabled state and checks their status
in the target catalog. Review the event definitions before enabling schedules
in the recovered database.
Logical restore requires matching engine versions.

For eligible MariaDB snapshots, **Overwrite an existing MariaDB database**
requires a detached application and a single managed application account with
database-scoped grants. Both the snapshot and target must contain only InnoDB
tables with foreign keys confined to their own schema. The agent stages and
verifies the import, exchanges the tables in one statement, and records them in a separate
rollback schema on the same instance. Restore as a new database remains
available for snapshots containing routines, events, triggers, or views.

For a PostgreSQL snapshot, choose **Overwrite an existing PostgreSQL database**,
select the managed instance, and retype the database name. Disconnect applications
from the target and acknowledge downtime and data replacement before queuing the
restore. The target must have a managed owner and no additional database grants.
SysCraft verifies the staged import, applies the target's managed ownership and
privilege policy, and exchanges database names in one PostgreSQL transaction.
Active sessions prevent the exchange. Applications reconnect using their existing
database name and credentials. Restore history shows the rollback database name,
which retains the pre-restore data and is registered on the same instance.
An interrupted operation checks the recorded PostgreSQL database IDs before
reporting a committed exchange. An unconfirmed exchange requires review.

Interrupted backup recovery checks recorded temporary resources. After the
logical import checkpoint, recovery can remove the unused staging database and
its scoped account after verifying ownership, credentials, and active
connections. Uncertain outcomes remain available for manual review.
Configuration snapshots contain bounded definitions and encrypted secret
records. They do not contain a complete control-plane database backup.

### Review retention and prune a repository

In **Repositories**, select a repository and a retention policy. Run **Preview
retention** and review the full snapshot IDs. The initiating administrator can
apply the review within 15 minutes by typing the repository name. The agent
recomputes the preview under the repository lock and requires an exact match
before forgetting those IDs. It checks that other snapshots still exist and
checks repository integrity before reporting success.

**Prune repository** is a separately confirmed operation that reclaims
unreferenced data. The agent checks the repository before and after pruning and
uses Restic's native locks. A failed maintenance operation can require
inspection of the repository before further jobs are admitted.

### Recover the control-plane database on a replacement host

Keep an encrypted off-host PostgreSQL dump together with the SysCraft revision,
the PostgreSQL major version and the deployment topology. Save the active and
retired database encryption keys, the authentication secret, agent tokens and
remote enrollment configuration separately in protected recovery storage.
Keep independently usable repository recovery exports and off-host copies of
local repositories. Preserve the agent ownership journal with the corresponding
managed workload storage when that infrastructure must be recovered.

Run these commands with Docker Compose from the deployment checkout. Keep the
compatibility record with the dump and retain the protected deployment
configuration separately. The dump includes authentication records and
encrypted application secrets. Its destination must be private, encrypted
storage on a recoverable system.

Define this function in the shell on both the source and replacement hosts.
The deployment revision identifies the exact SysCraft build, and the baseline
hash identifies its PostgreSQL schema. The keyring entry describes the
encrypted credential envelope format without including keys.

```sh
syscraft_recovery_compatibility() {
  revision=$(git rev-parse HEAD) || return
  schema=$(git hash-object apps/console/drizzle/0000_syscraft.sql) || return
  postgres_version=$(docker compose -f ops/production/compose.yaml exec -T postgres \
    psql -X -At --username=syscraft_cluster_admin --dbname=syscraft \
    --command 'SHOW server_version_num') || return
  printf '%s\n' \
    "syscraft_revision=$revision" \
    "schema_baseline=$schema" \
    "postgres_major=$((postgres_version / 10000))" \
    'agent_protocol=v1' 'snapshot_manifest=1' 'restic_repository=2' \
    'credential_envelope=1'
}
```

```sh
umask 077
: "${SYSCRAFT_RECOVERY_MEDIA:?Set the encrypted recovery mount}"
syscraft_recovery_compatibility > "$SYSCRAFT_RECOVERY_MEDIA/control-plane.compat" || exit 1
docker compose -f ops/production/compose.yaml exec -T postgres \
  pg_dump --format=custom --no-owner --no-privileges \
  --username=syscraft_cluster_admin --dbname=syscraft \
  > "$SYSCRAFT_RECOVERY_MEDIA/control-plane.dump"
```

On an isolated replacement host, restore the matching version and protected
configuration. Start only the PostgreSQL service. Provision the
`syscraft_control` role and an empty `syscraft` database using the existing
deployment bootstrap, before running application setup. Restore into this
empty database as the application owner. Compare its recovery compatibility
record before importing.

```sh
: "${SYSCRAFT_RECOVERY_MEDIA:?Set the encrypted recovery mount}"
expected=$(cat "$SYSCRAFT_RECOVERY_MEDIA/control-plane.compat") || exit 1
actual=$(syscraft_recovery_compatibility) || exit 1
if [ "$expected" != "$actual" ]; then
  printf '%s\n' 'Recovery compatibility mismatch. Start the recorded SysCraft revision and PostgreSQL major before importing.' >&2
  exit 1
fi
docker compose -f ops/production/compose.yaml exec -T postgres \
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --username=syscraft_cluster_admin --role=syscraft_control --dbname=syscraft \
  < "$SYSCRAFT_RECOVERY_MEDIA/control-plane.dump"
```

Start the console with the recovered keyring and the restored PostgreSQL
database on an isolated network. Keep production agents disconnected during
validation. Check administrator sign-in, decryption of a known retained secret,
repository access and the enrolled identities before reconnecting agents.
Inspect outstanding operations and compare the ownership journal to the recovered
infrastructure before dispatching mutations. The isolated CI drill provisions a
second PostgreSQL cluster with the production role bootstrap and removes the
source cluster before import. It verifies administrator sign-in, decrypts a
credential with the matching external keyring, reconnects the enrolled agent,
and runs a queued file verification against the independently retained Restic
repository. It compares the recovered ownership record with a live Docker
volume and checks that the set of managed volumes did not change.

### Restore into a new Docker volume

Choose **Restore as a new volume** on a volume snapshot and supply an unused
name. The agent validates the archive before creating the volume and rereads
the extracted files to check their contents, permissions and ownership.
Restoration into a retained bind directory or a volume with the same name is
rejected. After an interruption, the agent can discard an unattached staging
volume when its journal and Docker labels identify it as the restore target
and Docker manages its storage. Bind-backed staging data requires operator
inspection.

On Linux with `SYSCRAFT_VOLUME_ROOT` configured, choose **Overwrite an
existing volume** to restore into a detached managed bind-backed volume on
the repository's server. Retype its exact name and acknowledge replacement
and downtime. The agent verifies a staging restore, exchanges the two
directories atomically, and registers the previous contents as the rollback
volume shown in restore history. If the agent restarts after the exchange,
it checks both Docker volumes and their recorded directory identities before
publishing the recovered receipt. An exchange whose outcome remains uncertain
requires inspection. Detach the target from stopped containers
as well as running containers before starting.

On Linux with Docker-managed storage, the same overwrite form first tests the
snapshot in isolation and verifies a rollback volume containing the original
data. It then replaces the detached target's contents and reads them back.
This replacement takes place in multiple steps. If it is interrupted after the
rollback copy is verified, use the rollback volume shown in restore history to
recover the previous data before reconnecting applications.

### Restore WordPress

Select a WordPress snapshot with recorded runtime settings and choose
**Restore as a new WordPress site**. SysCraft creates a separate files volume,
database, and scoped database credentials on the repository's server. It
generates a fresh WordPress configuration, restores the archived files and
database, and updates the site URLs with WP-CLI. Only after file readback,
database, and local HTTP checks pass does it install the development hostname
route and verify HTTP through Traefik. Existing WordPress user accounts are
retained.

Choose **Overwrite an existing WordPress site** to restore onto a live
hostname on the same server. Enter the primary hostname twice and acknowledge
replacement and downtime. SysCraft first restores and verifies a separate
staging site. It then updates the staged site's canonical URL and switches the
live route through Traefik. If the live HTTP check fails, the agent restores
the prior route. The previous site's files and database are retained.

After an interrupted WordPress restore, recovery removes the recorded temporary
workspace and the verified import helper. If provisioning reached the staging
site, its files and database are preserved for inspection.

An offline WordPress backup records its temporary maintenance marker before
stopping the application. On completion or interrupted-backup reconciliation,
the agent resumes the recorded container and removes the matching marker.
Maintenance markers created outside the backup are preserved.

Choose **Test volume restore** on a volume snapshot to run the same archive
validation and readback comparison inside a disposable Docker container.
The container has no network or mounted volumes. The test removes it before
recording functional verification and creates no managed restore target.
