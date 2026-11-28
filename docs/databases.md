# Database management — Phase 7

## Current status

SysCraft manages private MariaDB 11.8 and PostgreSQL 18 instances, logical databases, application accounts, engine-specific grants, credentials, resource limits and application dependencies through the existing persistent operation system. Live database pages replace the prototype in live mode; demo mode remains simulated.

Existing WordPress databases, accounts, encrypted credentials and shared MariaDB containers remain unchanged. New WordPress websites resolve a ready managed MariaDB instance on the selected server and receive their own database and account. Deploy a compatible instance first; a missing instance stops admission rather than silently creating another shared server. Phase 6's domain, middleware and ACME milestones also remain pending.

## Rust capability

`apps/database` is the `syscraft-database` Cargo workspace member, re-exported by the agent as `syscraft_agent::database`. The existing Turborepo Rust tasks already build, lint, check and test all workspace members. Task inputs and development watching include the new crate alongside the agent and core.

The implementation uses SQLx 0.9's native PostgreSQL and MySQL/MariaDB drivers with Tokio and rustls. It provides:

- Explicit MariaDB and PostgreSQL engine models, supported version families (11.8 and 18), resource/connection-limit validation and stable error codes.
- Bounded authenticated health queries reporting actual engine version and sampling time. A successful TCP connection alone never produces a healthy result.
- Verified TLS with hostname/certificate checks for remote or loopback endpoints. Unencrypted transport is restricted to explicit private Docker addresses; these constructors are not deserializable HTTP request types. The caller must independently verify Docker ownership and endpoint provenance before constructing a private target. An RFC1918 address is not ownership proof.
- Separate provisioning/monitoring service-account namespaces. Root, PostgreSQL bootstrap, SysCraft control-plane and cluster-administrator logins are refused by the health client. Provisioning creates separate non-superuser PostgreSQL provisioners and unprivileged monitoring roles; MariaDB provisioners receive a controlled privilege set while monitors receive PROCESS rather than global application-data access. Bootstrap administrator credentials are used only on a newly allocated, ownership-verified instance.
- Password generation with 256 bits of operating-system randomness. Rust password wrappers redact Debug output, have no Serialize implementation and zeroize their owned buffers on drop. SQLx may retain its own transient connection-option copies; this is not a guarantee that every runtime allocation is erased.
- Strict ASCII identifiers, engine-specific length limits and quoting. System databases, PostgreSQL's reserved namespace and SysCraft's control-plane identities are protected.
- Distinct permission policies: MariaDB database-scoped capabilities; PostgreSQL database, schema, table, sequence, routine, future-object and ownership policies. Read/write presets do not grant routine execution or sequence-reset privileges by default. No preset exposes superuser, role administration or grant-option capabilities.
- Explicit MariaDB account-host identity: exact IP, localhost or a network/netmask; `%` requires acknowledgement. PostgreSQL roles have no account-host field.

Grants apply through native SQLx DDL. MariaDB privilege patterns escape underscores separately from ordinary identifier quoting. PostgreSQL application users have no superuser, role-creation, database-creation, replication or RLS-bypass capability; the provisioner inherits only the roles it creates using PostgreSQL's supported creator-grant setting. PostgreSQL schema/object/default grants currently target the public schema and objects created by the recorded database owner. Owner access cannot be downgraded through a permission preset. There is no arbitrary SQL endpoint, database command runner, new operation queue or replacement Docker manager.

## PostgreSQL metadata

Additive migrations `0004_natural_butterfly`, `0005_friendly_silhouette` and `0006_dizzy_ikaris` introduce six related tables:

| Table | Purpose |
| --- | --- |
| `database_instances` | Engine/version, target server, desired/observed state, resource limits, storage/network references and separate administrative/monitoring credential references |
| `managed_databases` | Logical databases, encoding/collation and PostgreSQL ownership |
| `database_users` | Instance-wide accounts/roles, MariaDB host restrictions and credential references |
| `database_grants` | Engine-specific database/user permission policies |
| `database_associations` | Website or Docker application relationships |
| `database_credentials` | Private authenticated-encryption envelopes, subject IDs and credential purposes |

Compound foreign keys prevent cross-instance grants, engine mismatches and cross-server application associations. PostgreSQL owners must belong to the same instance. Website associations are limited to MariaDB. Unique constraints reserve logical database names and account identities within the appropriate instance. Referenced unique indexes are created before compound foreign keys in the first migration.

Explicit public DTO mappers omit credential envelopes and administrative/monitoring/user credential references. Database mutations use the existing signed `POST /api/v1/docker/operations` capability with the narrow `database_operation` action. Read-only `POST /api/v1/databases/probe` and `/api/v1/databases/catalog` require both agent authentication and an expiring body-bound capability. The TypeScript server action layer and mutation services require administrator access; queued jobs recheck the actor before dispatch. Credentials and control-plane transition data never appear in public operation DTOs, and transition data is stripped before dispatch to the agent.

The migrations do not import, recreate or re-encrypt existing WordPress resources. The metadata-upgrade test preserves an existing website's encrypted secrets and hostname reservation.

## Credential encryption and recovery

New database credentials reuse the existing AES-256-GCM encryption primitive with a **dedicated random key**, independently of `BETTER_AUTH_SECRET`.

Development preparation creates `/var/lib/syscraft/console/development/database-encryption-key`; deployment preparation creates `/etc/syscraft/database-encryption-key`. Files are generated with mode 0600, preserved across setup runs and rejected if accessible to group/other users. Runtime configuration remains private. Production supplies the database key to the web application, not the agent environment file. Managed development uses the existing shared private development environment.

Configuration variables:

- `SYSCRAFT_DATABASE_ENCRYPTION_KEY`: required 64-character hexadecimal key; never falls back to the authentication secret.
- `SYSCRAFT_DATABASE_KEY_ID`: stable active-key label, default `primary-v1`.
- `SYSCRAFT_DATABASE_PREVIOUS_KEYS`: protected JSON configuration containing at most four previous key labels/values; defaults to an empty keyring.

Envelopes carry a version and key label. Their authenticated plaintext binds the password to a resource ID and a purpose (`instance_admin`, `instance_monitor` or `application_user`). Swapping subjects or purposes, tampering with ciphertext, or losing a required key fails closed. Ordinary listing/detail responses cannot reveal passwords.

Key rotation is an internal maintenance capability, not an administrator UI or automatic job in this milestone:

1. Pause credential-changing operations and back up the encrypted metadata together with the required keys, stored separately and protected.
2. Generate a new random key outside the database. Keep the previous key under its original label in protected operator configuration.
3. Persist the new active key/label and previous-key configuration in the deployment environment. Restart affected application processes; setup must receive the same labels/keyring on subsequent runs.
4. In a trusted server maintenance context, use `reencryptDatabaseCredential` with each row's expected subject and purpose, and update its envelope transactionally. The tested helper preserves the application password; it changes only encryption.
5. Verify every envelope with the active key before removing previous keys. Retain keys required by older encrypted backups. A standalone migration command is not provided yet.

If keys are lost, restore them from the protected key backup; generating replacement keys cannot decrypt existing envelopes. Legacy WordPress and operation payloads still use their existing authentication-secret-based encryption until an explicit later migration, so preserve that secret too. No automatic password rotation or account migration occurs.

## Verification

- Console tests cover engine-specific contracts, safe DTOs, relational boundaries, credential tampering/scope binding, key rotation, private persistent configuration and preservation of existing website metadata during upgrade.
- Rust tests cover identifier protection/quoting, account-host restrictions, permission templates, resource-limit validation, credential generation/redaction and connection/error boundaries.
- `CI=true bun ops/testing/database-native.ts` creates only disposable, labeled MariaDB 11.8 and PostgreSQL 18 containers with loopback-only ephemeral ports and a temporary test CA. It verifies authenticated SQLx connections, least-privilege monitoring accounts, encrypted sessions, rejected passwords, untrusted certificates and safe permission errors. It also applies all metadata migrations against its disposable PostgreSQL instance.
- The fixture runner removes its own containers/anonymous volumes and private temporary credential/certificate directory. It never accepts an existing database endpoint. The explicit native integration test is excluded from ordinary unit runs and executed separately in CI.

## Instance operations and live UI

- `/databases/instances/new` deploys a pinned official engine image with a dedicated persistent volume, private bridge and bounded CPU/RAM/connections. No host ports are published. Root/bootstrap passwords enter the new container through a root-owned mode-0600 file rather than Docker configuration environment values. Application credentials still necessarily enter explicitly configured application runtimes.
- Readiness requires authenticated native queries by the separate monitoring identity. Health samples include timestamps, engine version, uptime and connection counters; Docker supplies CPU/RAM readings. Unavailable values stay unavailable. Routine health samples are not persisted at high frequency.
- `/databases/instances` and the instance details page expose start, stop, restart, resource updates, users, databases and dependent applications. Shared-instance stop/restart requires explicit review. Deletion requires an empty stopped instance and always retains storage. CPU changes and RAM increases are supported; RAM decreases and restart-sensitive engine settings require a later planned configuration workflow. Connection limits are validated during deployment.
- `/databases/new` chooses an engine/ready instance, database configuration and PostgreSQL owner, then reviews and queues provisioning. Additional users can be created on the instance page. Database details show private connection metadata, storage/connections, recorded grants, permission presets, individual engine-specific privilege selections and Docker application associations. Database deletion needs an exact name and recovery-point acknowledgement.
- Catalog inspection compares managed names/accounts with actual engine state, reports missing objects and inspects effective MariaDB grants or PostgreSQL database/schema/existing-table/sequence access for the selected database. External database names remain read-only. Default-privilege and routine auditing is not exhaustive; operator changes outside the supported public-schema model require review rather than automatic repair.
- Linking a managed container explicitly joins the instance network. It does not silently inject credentials or redeploy an application. Configure the application through its deployment operation and use the scoped, audited credential-reveal workflow when necessary. Revealed credentials live only in temporary component state and clear after 30 seconds.

These engine operations require an agent on the Linux Docker host, where private bridge addresses are reachable. macOS control-plane development still uses PGlite; integration tests run a disposable Linux agent alongside their isolated engine instead of publishing application database ports to work around Docker Desktop networking.

## WordPress, rotation and recovery

New WordPress deployments reserve database/user/association metadata transactionally, create the objects through the managed native service and verify WordPress HTTP readiness. Existing sites continue using their original associations and secrets; they are not automatically adopted, recreated, moved or rotated. Inspect the existing site and keep its original credentials when planning explicit future adoption. Do not use a new database deployment as an adoption shortcut.

WordPress database links appear in website details. Site stop/delete does not stop the shared instance. Managed website database deletion is a separate database action; dependency checks prevent removal while an association remains. Retained website databases stay associated with the retained site until dependencies are deliberately resolved.

Password rotation prepares a new encrypted secret, changes the managed account, recreates a dependent managed WordPress runtime with the new configuration and verifies connectivity/readiness before publishing the new credential metadata. Container applications require explicit configuration/deployment coordination; rotation does not rewrite their environment automatically. There is no promise of atomic rollback across services.

Interrupted or partially failed database operations retain their encrypted payload and require inspection. Credential reveal is blocked while instance state is uncertain. The existing operation reconciliation action creates a scoped follow-up for instance deployment, permission changes and password rotations, preserving the original secret/intent and audit history. Successful follow-up clears the original intervention lock. Unknown databases/users are never automatically adopted or deleted; ambiguous creation failures remain blocked for operator inspection. The native journal records completed object ownership and steps independently of the control plane. Cancelling an unleased, pending operation releases its unstarted reservations; it does not undo dispatched native changes.

## Testing and Phase 8

`CI=true bun ops/testing/database-native.ts` also exercises native bootstrap, database/user creation, isolation (including similarly named MariaDB schemas), read-only/future-object grants, revocation, password rotation and safe logical deletion using disposable TLS fixtures. `CI=true bash ops/testing/database-instances.sh` deploys both engines inside an isolated nested Docker daemon, verifies lifecycle/storage retention, and runs two real managed WordPress sites through a shared MariaDB restart and safe website removal. The browser fixture uses its own generated route tree and a Linux agent, keeping normal development separate. Test daemons inherit standard proxy environment variables. For a local network that blocks nested registry access, `SYSCRAFT_TEST_PRELOAD_DATABASE_IMAGES=1` imports locally cached MariaDB/PostgreSQL images into the disposable browser daemon; `SYSCRAFT_TEST_DATABASE_BROWSER_ONLY=1` selects its PostgreSQL workflow. `SYSCRAFT_TEST_AGENT_IMAGE` can reuse a locally rebuilt test agent, and `SYSCRAFT_TEST_RUST_IMAGE` can reuse a toolchain image with cached dependencies. `SYSCRAFT_TEST_INSTANCE_FILTER` selects a Rust instance integration test; the instance runner also accepts preloaded database images. CI defaults still build and run all workflows.

Phase 8 still supplies backups, verified recovery points and restore workflows. Neither retained volumes nor a successful database operation establish a verified backup. No automatic engine upgrades, replication, public database exposure, arbitrary SQL editor, destructive restore or PITR implementation is provided here.

References: [SQLx native drivers and TLS](https://docs.rs/sqlx/0.9.0/sqlx/), [PostgreSQL role semantics](https://www.postgresql.org/docs/current/user-manag.html), [MariaDB account management](https://mariadb.com/docs/server/reference/sql-statements/account-management-sql-statements).
