# Database management — Phase 7

## Current status

Milestone 1 provides the database foundation. It does **not** complete Phase 7: instance deployment, database/user provisioning, live database pages, monitoring collection and application integration remain pending.

Existing WordPress databases, accounts, encrypted credentials and shared MariaDB containers remain unchanged. Phase 6's domain, middleware and ACME milestones also remain pending.

## Rust capability

`apps/database` is the `ferrix-database` Cargo workspace member, re-exported by the agent as `ferrix_agent::database`. The existing Turborepo Rust tasks already build, lint, check and test all workspace members. Task inputs and development watching include the new crate alongside the agent and core.

The implementation uses SQLx 0.9's native PostgreSQL and MySQL/MariaDB drivers with Tokio and rustls. It provides:

- Explicit MariaDB and PostgreSQL engine models, supported version families (11.8 and 18), resource/connection-limit validation and stable error codes.
- Bounded authenticated health queries reporting actual engine version and sampling time. A successful TCP connection alone never produces a healthy result.
- Verified TLS with hostname/certificate checks for remote or loopback endpoints. Unencrypted transport is restricted to explicit private Docker addresses; these constructors are not deserializable HTTP request types. The caller must independently verify Docker ownership and endpoint provenance before constructing a private target. An RFC1918 address is not ownership proof.
- Separate provisioning/monitoring service-account namespaces. Root, PostgreSQL bootstrap, Ferrix control-plane and cluster-administrator logins are refused by the health client. These name restrictions do not replace least-privilege account creation, which belongs to the provisioning milestone.
- Password generation with 256 bits of operating-system randomness. Rust password wrappers redact Debug output, have no Serialize implementation and zeroize their owned buffers on drop. SQLx may retain its own transient connection-option copies; this is not a guarantee that every runtime allocation is erased.
- Strict ASCII identifiers, engine-specific length limits and quoting. System databases, PostgreSQL's reserved namespace and Ferrix's control-plane identities are protected.
- Distinct permission policies: MariaDB database-scoped capabilities; PostgreSQL database, schema, table, sequence, routine, future-object and ownership policies. Read/write presets do not grant routine execution or sequence-reset privileges by default. No preset exposes superuser, role administration or grant-option capabilities.
- Explicit MariaDB account-host identity: exact IP, localhost or a network/netmask; `%` requires acknowledgement. PostgreSQL roles have no account-host field.

The policies specify desired permissions; this milestone does not apply grants or claim effective access. There is no arbitrary SQL endpoint, database command runner, new operation queue or replacement Docker manager.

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

Explicit public DTO mappers omit credential envelopes and administrative/monitoring/user credential references. No database HTTP API or live database UI is introduced yet. Agent HTTP authentication, server-action authorization and the persistent operation system remain unchanged; subsequent milestones will attach database capabilities to those existing boundaries.

The migrations do not import, recreate or re-encrypt existing WordPress resources. The metadata-upgrade test preserves an existing website's encrypted secrets and hostname reservation.

## Credential encryption and recovery

New database credentials reuse the existing AES-256-GCM encryption primitive with a **dedicated random key**, independently of `BETTER_AUTH_SECRET`.

Development preparation creates `.ferrix/development/database-encryption-key`; deployment preparation creates `.ferrix/production/database-encryption-key`. Files are generated with mode 0600, preserved across setup runs and rejected if accessible to group/other users. Runtime configuration remains private. Production supplies the database key to the web application, not the agent environment file. Managed development uses the existing shared private development environment.

Configuration variables:

- `FERRIX_DATABASE_ENCRYPTION_KEY`: required 64-character hexadecimal key; never falls back to the authentication secret.
- `FERRIX_DATABASE_KEY_ID`: stable active-key label, default `primary-v1`.
- `FERRIX_DATABASE_PREVIOUS_KEYS`: protected JSON configuration containing at most four previous key labels/values; defaults to an empty keyring.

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

## Remaining milestones and Phase 8 preparation

Next: managed instance deployment/readiness/lifecycle, private networking and metric collection. Then database/account/grant provisioning and password rotation; live pages and creation wizards; explicit WordPress metadata migration and application associations; reconciliation and partial-failure recovery.

The normalized engine/instance/application relationships and separate credential references support later engine-specific backup jobs. No verified backups, restore workflow, snapshots, replication or point-in-time recovery are supplied by this foundation. Volume retention is not a database backup. Full backup management belongs to Phase 8 after the remaining Phase 7 milestones.

References: [SQLx native drivers and TLS](https://docs.rs/sqlx/0.9.0/sqlx/), [PostgreSQL role semantics](https://www.postgresql.org/docs/current/user-manag.html), [MariaDB account management](https://mariadb.com/docs/server/reference/sql-statements/account-management-sql-statements).
