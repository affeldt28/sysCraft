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

Archives reject escaping paths and links, hard links, device entries and privileged modes. Temporary data and child output are bounded. Cleanup intents persist in the agent journal, including temporary readers, helpers and stopped writers; unresolved crash cleanup still needs operator reconciliation. Failed captures are not automatically replayed.

### Restore a logical database into a new database

From a database snapshot, select a ready managed instance of the same engine on
the repository's server and enter an unused database name. SysCraft reserves
the new database and account, validates the snapshot manifest and available
workspace capacity, then imports the dump under the new database account.
System and provisioning credentials are limited to creating the target
and never used to run the dump. The agent authenticates with the new account
and reads the restored tables before the console marks the database ready.

MariaDB dumps that include routines or events are rejected. The logical
restore supports matching engine versions. Existing database overwrite,
WordPress and Docker volume restoration, applied retention and pruning,
crash reconciliation, and full control-plane recovery remain open.
Configuration snapshots contain bounded definitions and encrypted secret
records. They do not contain a complete control-plane database backup.
