import '@tanstack/react-start/server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
	backupRepositoryCommandSchema,
	backupRepositoryCreateSchema,
	backupRestoreSchema,
	backupResultSchema,
	databaseIdentifierSchema,
	databasePermissionPreset,
	SYSCRAFT_VERSION,
	websiteRuntimeSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { resolveAgentIdentity } from './agent-credentials';
import {
	decryptBackupSecret,
	encryptBackupSecret,
	generateRepositoryPassword,
} from './backup-secrets';
import {
	decryptDatabaseCredential,
	encryptDatabaseCredential,
	generateDatabasePassword,
} from './database-credentials';
import { database } from './db';
import {
	auditEvents,
	backupDestinations,
	backupPolicies,
	backupRepositories,
	backupRestores,
	backupRetentionReviews,
	backupRuns,
	backupSecrets,
	backupSnapshots,
	databaseCredentials,
	databaseGrants,
	databaseInstances,
	databaseUsers,
	dockerResources,
	managedDatabases,
	operations,
	servers,
	user,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { componentId, ensureWorker, publicOperation } from './operations';
export type Transaction = Parameters<
	Parameters<ReturnType<typeof database>['db']['transaction']>[0]
>[0];
export async function administrator(actor: string) {
	await (await import('./rbac')).requirePermission(actor, 'backups.manage');
}
export async function repository(id: string, tx?: Transaction) {
	const [row] = await (tx ?? database().db)
		.select({ repository: backupRepositories, destination: backupDestinations })
		.from(backupRepositories)
		.innerJoin(backupDestinations, eq(backupRepositories.destinationId, backupDestinations.id))
		.where(eq(backupRepositories.id, id));
	if (!row) throw new ControlError('not_found');
	return row;
}
export async function repositorySpec(id: string, tx?: Transaction) {
	const { repository: row, destination } = await repository(id, tx);
	const [secret] = await (tx ?? database().db)
		.select()
		.from(backupSecrets)
		.where(eq(backupSecrets.id, row.credentialId));
	if (!secret) throw new ControlError('internal_error');
	const password = decryptBackupSecret(secret.envelope, row.id, 'repository');
	if (password.purpose !== 'repository') throw new ControlError('internal_error');
	let storage: { accessKey: string; secretKey: string } | undefined;
	if (destination.credentialId) {
		const [key] = await (tx ?? database().db)
			.select()
			.from(backupSecrets)
			.where(eq(backupSecrets.id, destination.credentialId));
		if (!key) throw new ControlError('internal_error');
		const decoded = decryptBackupSecret(key.envelope, destination.id, 'storage');
		if (decoded.purpose !== 'storage') throw new ControlError('internal_error');
		storage = decoded;
	}
	return {
		id: row.id,
		destination: destination.configuration,
		password: password.password,
		access_key: storage?.accessKey ?? null,
		secret_key: storage?.secretKey ?? null,
	};
}
const limits = {
	timeout_seconds: 480,
	temporary_bytes: 10737418240,
	upload_kib: 0,
	download_kib: 0,
};
export async function createRepository(
	value: z.infer<typeof backupRepositoryCreateSchema>,
	actor: string,
) {
	await administrator(actor);
	const input = backupRepositoryCreateSchema.parse(value),
		hash = fingerprint(input);
	const host = await server(input.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const row = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [existing] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (existing) {
			if (existing.fingerprint !== hash || existing.requestedBy !== actor)
				throw new ControlError('validation_error');
			return existing;
		}
		const id = crypto.randomUUID(),
			destinationId = crypto.randomUUID(),
			credentialId = crypto.randomUUID(),
			storageId = crypto.randomUUID(),
			operationId = crypto.randomUUID(),
			password = generateRepositoryPassword();
		await tx.insert(dockerResources).values({
			id,
			serverId: host.id,
			serverIdentity: identity,
			projectId: id,
			kind: 'backup_repository',
			name: input.name,
		});
		await tx.insert(backupSecrets).values({
			id: credentialId,
			subjectId: id,
			purpose: 'repository',
			envelope: encryptBackupSecret({ subjectId: id, purpose: 'repository', password }),
		});
		if (input.destination.type === 's3')
			await tx.insert(backupSecrets).values({
				id: storageId,
				subjectId: destinationId,
				purpose: 'storage',
				envelope: encryptBackupSecret({
					subjectId: destinationId,
					purpose: 'storage',
					accessKey: input.accessKey!,
					secretKey: input.secretKey!,
				}),
			});
		await tx.insert(backupDestinations).values({
			id: destinationId,
			serverId: host.id,
			name: input.name,
			configuration: input.destination,
			credentialId: input.destination.type === 's3' ? storageId : null,
		});
		await tx
			.insert(backupRepositories)
			.values({ id, serverId: host.id, destinationId, name: input.name, credentialId });
		const body = {
			id: operationId,
			resource_id: id,
			project_id: id,
			server_identity: identity,
			docker_id: null,
			request: {
				action: 'backup_operation',
				spec: {
					repository: {
						id,
						destination: input.destination,
						password,
						access_key: input.accessKey ?? null,
						secret_key: input.secretKey ?? null,
					},
					limits,
					request: { command: 'initialize' },
				},
			},
		};
		const [operation] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'backup_repository_initialize',
				resourceType: 'backup_repository',
				resourceId: id,
				serverId: host.id,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'backup_repository.initialize',
			resourceType: 'backup_repository',
			resourceId: id,
			result: 'queued',
		});
		return operation!;
	});
	ensureWorker();
	return publicOperation(row);
}
export async function assertRepositoryIdle(tx: Transaction, id: string) {
	const [busy] = await tx
		.select()
		.from(operations)
		.where(
			and(
				eq(operations.resourceId, id),
				sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
			),
		);
	if (busy) throw new ControlError('conflict');
}
export async function queueRepositoryOperation(
	tx: Transaction,
	repositoryId: string,
	request: Record<string, unknown>,
	idempotencyKey: string,
	actor: string,
	hash: string,
	type: string,
	extra: Record<string, unknown> = {},
) {
	const { repository: repo } = await repository(repositoryId, tx);
	const [host] = await tx.select().from(servers).where(eq(servers.id, repo.serverId));
	if (!host) throw new ControlError('not_found');
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	await assertRepositoryIdle(tx, repositoryId);
	const id = crypto.randomUUID();
	const payload = seal({
		id,
		resource_id: repo.id,
		project_id: repo.id,
		server_identity: identity,
		docker_id: null,
		request: {
			action: 'backup_operation',
			spec: { repository: await repositorySpec(repo.id, tx), limits, request },
		},
		...extra,
	});
	const [row] = await tx
		.insert(operations)
		.values({
			id,
			type,
			resourceType: 'backup_repository',
			resourceId: repo.id,
			serverId: repo.serverId,
			requestedBy: actor,
			idempotencyKey,
			fingerprint: hash,
			payload,
		})
		.returning();
	await tx.insert(auditEvents).values({
		id: crypto.randomUUID(),
		actor,
		action: type,
		resourceType: 'backup_repository',
		resourceId: repo.id,
		result: 'queued',
	});
	return row!;
}
export async function commandRepository(
	value: z.infer<typeof backupRepositoryCommandSchema>,
	actor: string,
) {
	await administrator(actor);
	const input = backupRepositoryCommandSchema.parse(value),
		hash = fingerprint(input);
	const row = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [existing] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (existing) {
			if (existing.fingerprint !== hash || existing.requestedBy !== actor)
				throw new ControlError('validation_error');
			return existing;
		}
		let request: Record<string, unknown>;
		let reviewId: string | undefined;
		if (input.command === 'check' || input.command === 'check_data')
			request = { command: 'check', full_data: input.command === 'check_data' };
		else if (input.command === 'inspect' || input.command === 'stats')
			request = { command: input.command };
		else if (input.command === 'prune') {
			const { repository: repo } = await repository(input.repositoryId, tx);
			if (input.confirmName !== repo.name) throw new ControlError('validation_error');
			request = { command: 'prune' };
		} else if (
			['retention_preview', 'retention_apply'].includes(input.command) &&
			input.policyId
		) {
			const [policy] = await tx
				.select()
				.from(backupPolicies)
				.where(
					and(
						eq(backupPolicies.id, input.policyId),
						eq(backupPolicies.repositoryId, input.repositoryId),
					),
				);
			if (!policy) throw new ControlError('not_found');
			request = {
				command: input.command,
				resource_id: policy.resourceId,
				policy_id: policy.id,
				retention: policy.retention,
			};
			if (input.command === 'retention_apply') {
				const { repository: repo } = await repository(input.repositoryId, tx);
				if (!input.previewId || input.confirmName !== repo.name)
					throw new ControlError('validation_error');
				const [review] = await tx
					.select()
					.from(backupRetentionReviews)
					.where(
						and(
							eq(backupRetentionReviews.id, input.previewId),
							eq(backupRetentionReviews.repositoryId, repo.id),
							eq(backupRetentionReviews.policyId, policy.id),
							eq(backupRetentionReviews.createdBy, actor),
							isNull(backupRetentionReviews.appliedAt),
							sql`${backupRetentionReviews.expiresAt} > now()`,
						),
					);
				if (
					!review ||
					!review.snapshotIds.length ||
					review.snapshotIds.length > 1000 ||
					policy.updatedAt > review.createdAt
				)
					throw new ControlError('conflict');
				const [activeRestore] = await tx
					.select({ id: backupRestores.id })
					.from(backupRestores)
					.innerJoin(backupSnapshots, eq(backupRestores.snapshotId, backupSnapshots.id))
					.where(
						and(
							eq(backupSnapshots.repositoryId, repo.id),
							inArray(backupSnapshots.resticId, review.snapshotIds),
							sql`${backupRestores.status} IN ('Pending','Running')`,
						),
					)
					.limit(1);
				if (activeRestore) throw new ControlError('conflict');
				reviewId = review.id;
				request.approved = review.snapshotIds;
			}
		} else throw new ControlError('validation_error');
		return queueRepositoryOperation(
			tx,
			input.repositoryId,
			request,
			input.idempotencyKey,
			actor,
			hash,
			`backup_repository_${input.command}`,
			{ backupTransition: { policyId: input.policyId, reviewId } },
		);
	});
	ensureWorker();
	return publicOperation(row);
}
function supportsDatabaseOverwrite(metadata: Record<string, unknown>) {
	return (
		metadata.engine === 'postgres' ||
		(metadata.engine === 'mariadb' &&
			!metadata.routines &&
			!metadata.events &&
			!metadata.views &&
			!metadata.triggers)
	);
}

export async function requestRestore(value: z.infer<typeof backupRestoreSchema>, actor: string) {
	await administrator(actor);
	const input = backupRestoreSchema.parse(value);
	if (
		((input.mode === 'test' || input.mode === 'files') && Boolean(input.targetInstanceId)) ||
		(input.mode === 'overwrite'
			? !input.acknowledgeDataLoss ||
				!input.acknowledgeDowntime ||
				input.confirmName !== input.targetName
			: input.acknowledgeDataLoss || input.acknowledgeDowntime || input.confirmName)
	)
		throw new ControlError('validation_error');
	const hash = fingerprint(input);
	const row = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [existing] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (existing) {
			if (existing.fingerprint !== hash || existing.requestedBy !== actor)
				throw new ControlError('validation_error');
			return existing;
		}
		const [snapshot] = await tx
			.select()
			.from(backupSnapshots)
			.where(
				and(eq(backupSnapshots.id, input.snapshotId), isNull(backupSnapshots.forgottenAt)),
			);
		if (!snapshot) throw new ControlError('not_found');
		const source = {
			snapshot_id: snapshot.resticId,
			resource_id: snapshot.resourceId,
			policy_id: snapshot.policyId,
		};
		if (input.mode === 'overwrite' && snapshot.resourceType === 'database') {
			if (!input.targetInstanceId) throw new ControlError('validation_error');
			const engine = snapshot.metadata.engine;
			if (engine !== 'postgres' && engine !== 'mariadb')
				throw new ControlError('validation_error');
			if (!supportsDatabaseOverwrite(snapshot.metadata))
				throw new ControlError('validation_error');
			const name = databaseIdentifierSchema(engine).parse(input.targetName);
			const [database] = await tx
				.select()
				.from(managedDatabases)
				.where(
					and(
						eq(managedDatabases.instanceId, input.targetInstanceId),
						eq(managedDatabases.engine, engine),
						eq(managedDatabases.name, name),
						eq(managedDatabases.observedState, 'ready'),
						isNull(managedDatabases.deletedAt),
					),
				);
			if (!database) throw new ControlError('not_found');
			const grants = await tx
				.select({ userId: databaseGrants.userId })
				.from(databaseGrants)
				.where(eq(databaseGrants.databaseId, database.id))
				.limit(2);
			const accountId = database.ownerId ?? grants[0]?.userId;
			if (!accountId || grants.length !== 1 || grants[0]?.userId !== accountId)
				throw new ControlError('conflict');
			const [owner] = await tx
				.select({ id: databaseUsers.id, envelope: databaseCredentials.envelope })
				.from(databaseUsers)
				.innerJoin(
					databaseCredentials,
					eq(databaseUsers.credentialId, databaseCredentials.id),
				)
				.where(
					and(
						eq(databaseUsers.id, accountId),
						engine === 'mariadb' ? eq(databaseUsers.accountHost, '%') : undefined,
						eq(databaseUsers.status, 'active'),
						isNull(databaseUsers.deletedAt),
					),
				);
			if (!owner) throw new ControlError('conflict');
			const stageName = `restore_${crypto.randomUUID().replaceAll('-', '')}`;
			const target = await reserveDatabaseRestore(
				tx,
				snapshot,
				input.targetInstanceId,
				stageName,
			);
			const operation = await queueRepositoryOperation(
				tx,
				snapshot.repositoryId,
				{
					command: 'restore_database',
					...source,
					target: {
						...target,
						overwrite: {
							database_id: database.id,
							owner_id: owner.id,
							name,
							password: decryptDatabaseCredential(
								owner.envelope,
								owner.id,
								'application_user',
							),
						},
					},
				},
				input.idempotencyKey,
				actor,
				hash,
				'backup_restore_database',
				{
					backupTransition: {
						databaseStageId: target.database_id,
						databaseOwnerId: owner.id,
					},
				},
			);
			await tx.insert(backupRestores).values({
				id: crypto.randomUUID(),
				snapshotId: snapshot.id,
				operationId: operation.id,
				targetResourceId: database.id,
				mode: input.mode,
			});
			return operation;
		}
		if (input.mode === 'overwrite' && snapshot.resourceType !== 'website') {
			if (snapshot.resourceType !== 'volume' || input.targetInstanceId)
				throw new ControlError('validation_error');
			const { repository: repo } = await repository(snapshot.repositoryId, tx);
			const [target] = await tx
				.select()
				.from(dockerResources)
				.where(
					and(
						eq(dockerResources.serverId, repo.serverId),
						eq(dockerResources.kind, 'volume'),
						eq(dockerResources.name, input.targetName),
						isNull(dockerResources.deletedAt),
					),
				);
			if (!target || target.dockerId !== input.targetName)
				throw new ControlError('not_found');
			const operation = await queueRepositoryOperation(
				tx,
				repo.id,
				{
					command: 'restore_volume',
					...source,
					name: target.dockerId,
					overwrite_resource_id: target.id,
				},
				input.idempotencyKey,
				actor,
				hash,
				'backup_restore_volume',
				{
					backupTransition: { volumeName: target.dockerId },
				},
			);
			await tx.insert(backupRestores).values({
				id: crypto.randomUUID(),
				snapshotId: snapshot.id,
				operationId: operation.id,
				targetResourceId: target.id,
				mode: input.mode,
			});
			return operation;
		}
		if (
			(input.mode === 'new' || input.mode === 'overwrite') &&
			snapshot.resourceType === 'website'
		) {
			if (input.targetInstanceId) throw new ControlError('validation_error');
			const runtime = websiteRuntimeSchema.safeParse(snapshot.metadata.wordpress_runtime);
			if (!runtime.success || runtime.data.type !== 'wordpress')
				throw new ControlError('validation_error');
			const { repository: repo } = await repository(snapshot.repositoryId, tx);
			const [live] =
				input.mode === 'overwrite'
					? await tx
							.select({ id: websites.id })
							.from(websites)
							.where(
								and(
									eq(websites.serverId, repo.serverId),
									eq(websites.primaryDomain, input.targetName),
									eq(websites.type, 'wordpress'),
									eq(websites.observedState, 'running'),
									isNull(websites.deletedAt),
								),
							)
					: [];
			if (input.mode === 'overwrite' && !live) throw new ControlError('not_found');
			const [host] = await tx.select().from(servers).where(eq(servers.id, repo.serverId));
			const identity = host ? await resolveAgentIdentity(host.endpointRef) : null;
			if (!host || !identity) throw new ControlError('agent_unavailable');
			await assertRepositoryIdle(tx, repo.id);
			const siteId = crypto.randomUUID();
			const { reserveWebsite } = await import('./websites');
			const { operationId } = await reserveWebsite(
				tx,
				{
					idempotencyKey: input.idempotencyKey,
					name: live ? `Restore for ${input.targetName}`.slice(0, 100) : input.targetName,
					title: input.targetName,
					description: '',
					serverId: host.id,
					hostname: `restore-${siteId}.localhost`,
					runtime: runtime.data,
					adminUsername: `restore_${siteId.replaceAll('-', '')}`,
					adminEmail: `restore-${siteId}@example.invalid`,
					adminPassword: randomBytes(32).toString('hex'),
					language: 'en_US',
				},
				actor,
				{
					identity,
					githubToken: null,
					hash,
					restore: {
						siteId,
						source: {
							...source,
							repository: await repositorySpec(repo.id, tx),
							limits,
							...(live ? { overwrite_site_id: live.id } : {}),
						},
					},
				},
			);
			await tx.insert(backupRestores).values({
				id: crypto.randomUUID(),
				snapshotId: snapshot.id,
				operationId,
				targetResourceId: live?.id ?? siteId,
				mode: input.mode,
			});
			const [operation] = await tx
				.select()
				.from(operations)
				.where(eq(operations.id, operationId));
			if (!operation) throw new ControlError('internal_error');
			return operation;
		}
		const test = input.mode === 'test';
		if (test && snapshot.resourceType !== 'volume') throw new ControlError('validation_error');
		const volume = input.mode === 'new' && snapshot.resourceType === 'volume';
		if (
			input.mode === 'new' &&
			(volume
				? input.targetInstanceId ||
					!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(input.targetName)
				: snapshot.resourceType !== 'database' || !input.targetInstanceId)
		)
			throw new ControlError('validation_error');
		const target = input.targetInstanceId
			? await reserveDatabaseRestore(tx, snapshot, input.targetInstanceId, input.targetName)
			: null;
		const operation = await queueRepositoryOperation(
			tx,
			snapshot.repositoryId,
			target
				? { command: 'restore_database', ...source, target }
				: volume
					? { command: 'restore_volume', ...source, name: input.targetName }
					: test
						? { command: 'test_volume', ...source }
						: {
								command: 'verify_files',
								...source,
								resource_type: snapshot.resourceType,
							},
			input.idempotencyKey,
			actor,
			hash,
			target
				? 'backup_restore_database'
				: volume
					? 'backup_restore_volume'
					: test
						? 'backup_test_volume'
						: 'backup_restore_files',
			{ backupTransition: { volumeName: volume ? input.targetName : undefined } },
		);
		await tx.insert(backupRestores).values({
			id: crypto.randomUUID(),
			snapshotId: snapshot.id,
			operationId: operation.id,
			targetResourceId: volume
				? componentId(operation.id, 'restore-volume')
				: target?.database_id,
			mode: input.mode,
		});
		return operation;
	});
	ensureWorker();
	return publicOperation(row);
}

async function reserveDatabaseRestore(
	tx: Transaction,
	snapshot: typeof backupSnapshots.$inferSelect,
	instanceId: string,
	targetName: string,
) {
	if (snapshot.resourceType !== 'database') throw new ControlError('validation_error');
	const { repository: repo } = await repository(snapshot.repositoryId, tx);
	const [instance] = await tx
		.select()
		.from(databaseInstances)
		.where(
			and(
				eq(databaseInstances.id, instanceId),
				eq(databaseInstances.serverId, repo.serverId),
				eq(databaseInstances.purpose, 'hosting'),
				isNull(databaseInstances.deletedAt),
			),
		);
	if (!instance) throw new ControlError('not_found');
	if (instance.observedState !== 'ready' || snapshot.metadata.engine !== instance.engine)
		throw new ControlError('conflict');
	const name = databaseIdentifierSchema(instance.engine).parse(targetName);
	const [existing] = await tx
		.select({ id: managedDatabases.id })
		.from(managedDatabases)
		.where(
			and(
				eq(managedDatabases.instanceId, instanceId),
				eq(managedDatabases.name, name),
				isNull(managedDatabases.deletedAt),
			),
		);
	if (existing) throw new ControlError('conflict');
	const [busy] = await tx
		.select({ id: operations.id })
		.from(operations)
		.where(
			and(
				eq(operations.serverId, repo.serverId),
				sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
			),
		);
	if (busy) throw new ControlError('conflict');
	const [admin] = await tx
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, instance.adminCredentialId));
	const [monitor] = await tx
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, instance.monitorCredentialId));
	if (!admin || !monitor) throw new ControlError('internal_error');
	const id = crypto.randomUUID();
	const accountId = componentId(id, 'restore-account');
	const password = generateDatabasePassword();
	const credentialId = crypto.randomUUID();
	const maria = instance.engine === 'mariadb';
	await tx.insert(databaseCredentials).values({
		id: credentialId,
		subjectId: accountId,
		purpose: 'application_user',
		envelope: encryptDatabaseCredential(accountId, 'application_user', password),
	});
	await tx.insert(databaseUsers).values({
		id: accountId,
		instanceId,
		engine: instance.engine,
		username: `restore_${accountId.replaceAll('-', '')}`,
		accountHost: maria ? '%' : null,
		acknowledgeWildcard: maria,
		credentialId,
	});
	await tx.insert(managedDatabases).values({
		id,
		instanceId,
		engine: instance.engine,
		name,
		ownerId: maria ? null : accountId,
		encoding: maria ? 'utf8mb4' : 'UTF8',
		collation: maria ? 'utf8mb4_unicode_ci' : null,
		observedState: 'provisioning',
	});
	return {
		instance_id: instanceId,
		database_id: id,
		account_id: accountId,
		name,
		password,
		instance: {
			command: 'inspect',
			bootstrap_password: null,
			acknowledge_dependencies: false,
			admin_password: decryptDatabaseCredential(admin.envelope, instanceId, 'instance_admin'),
			monitor_password: decryptDatabaseCredential(
				monitor.envelope,
				instanceId,
				'instance_monitor',
			),
			configuration: {
				engine: instance.engine,
				version: instance.version,
				cpu_cores: instance.cpuCores,
				memory_mib: instance.memoryMib,
				max_connections: instance.maxConnections,
			},
		},
	};
}

export async function backupOverview() {
	ensureWorker();
	const db = database().db;
	const [rows, policies, runs, snapshotRows, restoreRows, databaseRestoreTargets, reviews] =
		await Promise.all([
			db
				.select({
					repository: backupRepositories,
					destination: backupDestinations,
					serverName: servers.name,
				})
				.from(backupRepositories)
				.innerJoin(
					backupDestinations,
					eq(backupDestinations.id, backupRepositories.destinationId),
				)
				.innerJoin(servers, eq(servers.id, backupRepositories.serverId)),
			db.select().from(backupPolicies).orderBy(desc(backupPolicies.createdAt)),
			db.select().from(backupRuns).orderBy(desc(backupRuns.createdAt)).limit(100),
			db
				.select()
				.from(backupSnapshots)
				.where(isNull(backupSnapshots.forgottenAt))
				.orderBy(desc(backupSnapshots.createdAt))
				.limit(100),
			db.select().from(backupRestores).orderBy(desc(backupRestores.createdAt)).limit(100),
			db
				.select({
					id: databaseInstances.id,
					name: databaseInstances.name,
					engine: databaseInstances.engine,
					serverId: databaseInstances.serverId,
				})
				.from(databaseInstances)
				.where(
					and(
						eq(databaseInstances.purpose, 'hosting'),
						eq(databaseInstances.observedState, 'ready'),
						isNull(databaseInstances.deletedAt),
					),
				),
			db
				.select()
				.from(backupRetentionReviews)
				.orderBy(desc(backupRetentionReviews.createdAt))
				.limit(30),
		]);
	return {
		repositories: rows.map(({ repository: repo, destination, serverName }) => ({
			id: repo.id,
			name: repo.name,
			serverId: repo.serverId,
			serverName,
			destination: destination.configuration,
			health: repo.health,
			repositoryIdentifier: repo.repositoryIdentifier,
			lastCheckedAt: repo.lastCheckedAt?.toISOString() ?? null,
			remote: destination.configuration.type === 's3',
		})),
		policies,
		runs,
		snapshots: snapshotRows.map(({ metadata, ...row }) => ({
			...row,
			websiteRestoreAvailable:
				row.resourceType === 'website' && Boolean(metadata.wordpress_runtime),
			databaseOverwriteAvailable:
				row.resourceType === 'database' && supportsDatabaseOverwrite(metadata),
			engine:
				metadata.engine === 'mariadb' || metadata.engine === 'postgres'
					? metadata.engine
					: null,
		})),
		restores: restoreRows.map(({ verification, ...restore }) => ({
			...restore,
			filesVerified: verification?.level === 'files_verified',
			resourceVerified: verification?.level === 'restore_tested',
			rollbackDatabase:
				typeof verification?.rollbackDatabase === 'string'
					? verification.rollbackDatabase
					: null,
			rollbackVolume:
				typeof verification?.rollbackVolume === 'string'
					? verification.rollbackVolume
					: null,
		})),
		databaseRestoreTargets,
		reviews,
	};
}
export async function applyBackupResult(
	tx: Transaction,
	row: typeof operations.$inferSelect,
	receipt: { status: string; result?: unknown; code: string | null },
) {
	const result = backupResultSchema.safeParse(receipt.result);
	if (receipt.status === 'Succeeded' && !result.success)
		throw new ControlError('agent_unavailable');
	if (
		[
			'backup_restore_files',
			'backup_restore_database',
			'backup_restore_volume',
			'backup_test_volume',
		].includes(row.type)
	) {
		const terminal = ['Succeeded', 'Failed', 'Interrupted', 'Cancelled'].includes(
			receipt.status,
		);
		const details = result.success ? result.data : null;
		const [restore] = await tx
			.select()
			.from(backupRestores)
			.where(eq(backupRestores.operationId, row.id));
		if (!restore) throw new ControlError('internal_error');
		const verified = row.type === 'backup_restore_files' ? 'files_verified' : 'restore_tested';
		const rollbackVolume =
			row.type === 'backup_restore_volume' &&
			restore.mode === 'overwrite' &&
			details?.rollback_volume === `syscraft-rollback-${row.id}`
				? details.rollback_volume
				: undefined;
		const databaseOverwrite =
			row.type === 'backup_restore_database' && restore.mode === 'overwrite'
				? z
						.object({
							backupTransition: z.object({
								databaseStageId: z.uuid(),
								databaseOwnerId: z.uuid(),
							}),
						})
						.parse(unseal(row.payload!)).backupTransition
				: null;
		if (
			receipt.status === 'Succeeded' &&
			(details?.verification !== verified ||
				(verified === 'restore_tested' &&
					row.type !== 'backup_test_volume' &&
					details.restored_resource_id !== restore.targetResourceId))
		)
			throw new ControlError('agent_unavailable');
		if (row.type === 'backup_test_volume' && receipt.status === 'Succeeded') {
			if (typeof details?.verified_files !== 'number' || details.restored_resource_id)
				throw new ControlError('agent_unavailable');
			await tx
				.update(backupSnapshots)
				.set({ verification: 'restore_tested', verifiedAt: new Date() })
				.where(eq(backupSnapshots.id, restore.snapshotId));
		} else if (
			row.type === 'backup_restore_volume' &&
			(receipt.status === 'Succeeded' || (terminal && rollbackVolume))
		) {
			const { backupTransition } = z
				.object({ backupTransition: z.object({ volumeName: z.string() }) })
				.parse(unseal(row.payload!));
			if (
				!restore.targetResourceId ||
				(receipt.status === 'Succeeded' &&
					(details?.restored_docker_id !== backupTransition.volumeName ||
						typeof details.verified_files !== 'number'))
			)
				throw new ControlError('agent_unavailable');
			const [repo] = await tx
				.select()
				.from(dockerResources)
				.where(eq(dockerResources.id, row.resourceId));
			if (!repo) throw new ControlError('internal_error');
			const overwrite = restore.mode === 'overwrite';
			const rollback = `syscraft-rollback-${row.id}`;
			if (overwrite && !rollbackVolume) throw new ControlError('agent_unavailable');
			await tx
				.insert(dockerResources)
				.values({
					id: overwrite
						? componentId(row.id, 'restore-volume')
						: restore.targetResourceId,
					serverId: row.serverId,
					serverIdentity: repo.serverIdentity,
					projectId: row.id,
					kind: 'volume',
					name: overwrite ? rollback : backupTransition.volumeName,
					dockerId: overwrite ? rollback : backupTransition.volumeName,
				})
				.onConflictDoNothing();
			if (receipt.status === 'Succeeded')
				await tx
					.update(backupSnapshots)
					.set({ verification: 'restore_tested', verifiedAt: new Date() })
					.where(eq(backupSnapshots.id, restore.snapshotId));
		} else if (
			row.type === 'backup_restore_database' &&
			receipt.status === 'Succeeded' &&
			restore.targetResourceId
		) {
			const rollback = `rollback_${row.id.replaceAll('-', '')}`;
			if (
				databaseOverwrite &&
				(details?.rollback_database !== rollback ||
					details.rollback_resource_id !== databaseOverwrite.databaseStageId)
			)
				throw new ControlError('agent_unavailable');
			const [database] = await tx
				.update(managedDatabases)
				.set({
					observedState: 'ready',
					updatedAt: new Date(),
					...(databaseOverwrite
						? {
								name: rollback,
								ownerId: sql`CASE WHEN ${managedDatabases.engine} = 'postgres'
									THEN ${databaseOverwrite.databaseOwnerId} ELSE NULL END`,
							}
						: {}),
				})
				.where(
					eq(
						managedDatabases.id,
						databaseOverwrite?.databaseStageId ?? restore.targetResourceId,
					),
				)
				.returning();
			if (!database) throw new ControlError('internal_error');
			const account = componentId(database.id, 'restore-account');
			let policy = databasePermissionPreset(database.engine, 'application_owner');
			if (databaseOverwrite) {
				const [grant] = await tx
					.select({ policy: databaseGrants.policy })
					.from(databaseGrants)
					.where(
						and(
							eq(databaseGrants.databaseId, restore.targetResourceId),
							eq(databaseGrants.userId, databaseOverwrite.databaseOwnerId),
						),
					);
				if (!grant) throw new ControlError('internal_error');
				policy = grant.policy;
			}
			await tx
				.update(databaseUsers)
				.set({ status: 'active', updatedAt: new Date() })
				.where(eq(databaseUsers.id, account));
			await tx
				.insert(databaseGrants)
				.values({
					databaseId: database.id,
					userId: databaseOverwrite?.databaseOwnerId ?? account,
					instanceId: database.instanceId,
					engine: database.engine,
					policy,
				})
				.onConflictDoNothing();
			await tx
				.update(backupSnapshots)
				.set({ verification: 'restore_tested', verifiedAt: new Date() })
				.where(eq(backupSnapshots.id, restore.snapshotId));
		} else if (row.type === 'backup_restore_database' && terminal && restore.targetResourceId) {
			const stagingId = databaseOverwrite?.databaseStageId ?? restore.targetResourceId;
			await tx
				.update(managedDatabases)
				.set({ observedState: 'failed', updatedAt: new Date() })
				.where(eq(managedDatabases.id, stagingId));
			await tx
				.update(databaseUsers)
				.set({ status: 'failed', updatedAt: new Date() })
				.where(eq(databaseUsers.id, componentId(stagingId, 'restore-account')));
		}
		await tx
			.update(backupRestores)
			.set({
				status: receipt.status,
				startedAt: row.startedAt ?? new Date(),
				...(terminal ? { completedAt: new Date() } : {}),
				...(details?.verification === verified
					? {
							verification: {
								level: verified,
								bytes: details.bytes,
								tables: details.verified_tables,
								rollbackDatabase: details.rollback_database,
								rollbackVolume,
							},
						}
					: rollbackVolume && terminal
						? { verification: { rollbackVolume } }
						: {}),
			})
			.where(eq(backupRestores.operationId, row.id));
		if (details)
			await tx.update(operations).set({ result: details }).where(eq(operations.id, row.id));
		return;
	}
	if (
		receipt.status === 'Succeeded' &&
		result.success &&
		[
			'backup_repository_retention_preview',
			'backup_repository_retention_apply',
			'backup_repository_prune',
		].includes(row.type)
	) {
		const transition = z
			.object({
				backupTransition: z.object({
					policyId: z.uuid().optional(),
					reviewId: z.uuid().optional(),
				}),
			})
			.parse(unseal(row.payload!)).backupTransition;
		const now = new Date();
		if (row.type === 'backup_repository_retention_preview') {
			if (!transition.policyId || !result.data.preview)
				throw new ControlError('agent_unavailable');
			await tx
				.insert(backupRetentionReviews)
				.values({
					id: crypto.randomUUID(),
					repositoryId: row.resourceId,
					policyId: transition.policyId,
					operationId: row.id,
					snapshotIds: result.data.preview,
					createdBy: row.requestedBy,
					expiresAt: new Date(now.getTime() + 15 * 60_000),
				})
				.onConflictDoNothing();
		} else if (row.type === 'backup_repository_retention_apply') {
			if (!transition.reviewId || !result.data.removed)
				throw new ControlError('agent_unavailable');
			const [review] = await tx
				.select()
				.from(backupRetentionReviews)
				.where(eq(backupRetentionReviews.id, transition.reviewId));
			if (
				!review ||
				JSON.stringify(review.snapshotIds) !== JSON.stringify(result.data.removed)
			)
				throw new ControlError('agent_unavailable');
			await tx
				.update(backupRetentionReviews)
				.set({ appliedAt: now })
				.where(eq(backupRetentionReviews.id, review.id));
			await tx
				.update(backupSnapshots)
				.set({ forgottenAt: now })
				.where(
					and(
						eq(backupSnapshots.repositoryId, row.resourceId),
						eq(backupSnapshots.policyId, review.policyId),
						inArray(backupSnapshots.resticId, result.data.removed),
					),
				);
		} else if (result.data.pruned !== true) {
			throw new ControlError('agent_unavailable');
		}
	}
	await tx
		.update(backupRepositories)
		.set({
			updatedAt: new Date(),
			...(receipt.status === 'Failed' ? { health: 'failed' } : {}),
			...(result.success && receipt.status === 'Succeeded'
				? {
						health:
							result.data.verification === 'repository_checked' ? 'checked' : 'ready',
						...(result.data.repository_id
							? { repositoryIdentifier: result.data.repository_id }
							: {}),
						...(result.data.verification === 'repository_checked'
							? { lastCheckedAt: new Date() }
							: {}),
					}
				: {}),
		})
		.where(eq(backupRepositories.id, row.resourceId));
	if (result.success)
		await tx.update(operations).set({ result: result.data }).where(eq(operations.id, row.id));
	const [run] = await tx.select().from(backupRuns).where(eq(backupRuns.operationId, row.id));
	if (run) {
		const terminal = ['Succeeded', 'Failed', 'Interrupted', 'Cancelled'].includes(
			receipt.status,
		);
		const data = result.success ? result.data : null;
		if (
			receipt.status === 'Succeeded' &&
			(!data?.snapshot ||
				!data.manifest ||
				data.manifest.resource_id !== run.resourceId ||
				![
					`syscraft-repository:${run.repositoryId}`,
					`syscraft-resource:${run.resourceId}`,
					`syscraft-policy:${run.policyId}`,
					`syscraft-run:${run.id}`,
				].every((tag) => data.snapshot!.tags.includes(tag)))
		)
			throw new ControlError('agent_unavailable');
		await tx
			.update(backupRuns)
			.set({
				status: receipt.status,
				errorCode: receipt.code,
				startedAt: row.startedAt ?? new Date(),
				...(terminal ? { completedAt: new Date() } : {}),
				...(data?.snapshot ? { snapshotId: data.snapshot.id, bytes: data.bytes } : {}),
			})
			.where(eq(backupRuns.id, run.id));
		if (receipt.status === 'Succeeded' && data?.snapshot && data.manifest) {
			const [prior] = await tx
				.select()
				.from(backupSnapshots)
				.where(eq(backupSnapshots.runId, run.id));
			if (!prior)
				await tx.insert(backupSnapshots).values({
					id: crypto.randomUUID(),
					repositoryId: run.repositoryId,
					policyId: run.policyId,
					resourceId: run.resourceId,
					resourceType: data.manifest.resource_type,
					runId: run.id,
					resticId: data.snapshot.id,
					metadata: data.manifest,
					verification: 'metadata_verified',
				});
			await tx
				.update(backupPolicies)
				.set({ lastRunAt: new Date(), consecutiveFailures: 0 })
				.where(eq(backupPolicies.id, run.policyId));
		} else if (terminal) {
			await tx
				.update(backupPolicies)
				.set({ consecutiveFailures: sql`${backupPolicies.consecutiveFailures}+1` })
				.where(eq(backupPolicies.id, run.policyId));
		}
	}
}
export async function exportRepositoryRecovery(id: string, confirmName: string, actor: string) {
	await administrator(actor);
	const { repository: repo, destination } = await repository(id);
	if (confirmName !== repo.name) throw new ControlError('validation_error');
	const spec = await repositorySpec(id);
	const host = await server(repo.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	await database().db.insert(auditEvents).values({
		id: crypto.randomUUID(),
		actor,
		action: 'backup_repository.recovery_export',
		resourceType: 'backup_repository',
		resourceId: id,
		result: 'exported',
	});
	return {
		format: 'syscraft-repository-recovery-v1',
		repositoryId: id,
		repositoryIdentifier: repo.repositoryIdentifier,
		serverId: repo.serverId,
		agentIdentity: identity,
		namespace: `syscraft/${createHash('sha256').update(identity).digest('hex')}/${id}`,
		relativeLocalPath: `repositories/${id}`,
		destination: destination.configuration,
		password: spec.password,
		accessKey: spec.access_key,
		secretKey: spec.secret_key,
		warning:
			'Sensitive recovery material. Store offline separately from SysCraft. Local repositories do not survive loss of their server.',
	};
}

async function sourceForBackup(tx: Transaction, policy: typeof backupPolicies.$inferSelect) {
	const schema = await import('./db/schema');
	async function logical(id: string) {
		const [db] = await tx
			.select()
			.from(schema.managedDatabases)
			.where(
				and(eq(schema.managedDatabases.id, id), isNull(schema.managedDatabases.deletedAt)),
			);
		if (!db) throw new ControlError('not_found');
		const [instance] = await tx
			.select()
			.from(schema.databaseInstances)
			.where(
				and(
					eq(schema.databaseInstances.id, db.instanceId),
					eq(schema.databaseInstances.serverId, policy.serverId),
					eq(schema.databaseInstances.purpose, 'hosting'),
					isNull(schema.databaseInstances.deletedAt),
				),
			);
		if (!instance || instance.observedState !== 'ready') throw new ControlError('conflict');
		const [key] = await tx
			.select()
			.from(schema.databaseCredentials)
			.where(eq(schema.databaseCredentials.id, instance.adminCredentialId));
		if (!key) throw new ControlError('internal_error');
		return {
			instance_id: instance.id,
			database_id: db.id,
			admin_password: (await import('./database-credentials')).decryptDatabaseCredential(
				key.envelope,
				instance.id,
				'instance_admin',
			),
		};
	}
	if (policy.resourceType === 'database')
		return { type: 'database', database: await logical(policy.resourceId) };
	if (policy.resourceType === 'website') {
		const [site] = await tx
			.select()
			.from(schema.websites)
			.where(
				and(
					eq(schema.websites.id, policy.resourceId),
					eq(schema.websites.serverId, policy.serverId),
					isNull(schema.websites.deletedAt),
				),
			);
		if (!site) throw new ControlError('not_found');
		const [restored] = await tx
			.select({ backendId: operations.resourceId })
			.from(backupRestores)
			.innerJoin(operations, eq(backupRestores.operationId, operations.id))
			.where(
				and(
					eq(backupRestores.targetResourceId, site.id),
					eq(backupRestores.mode, 'overwrite'),
					eq(backupRestores.status, 'Succeeded'),
					eq(operations.type, 'website_deploy'),
					eq(operations.serverId, site.serverId),
				),
			)
			.orderBy(desc(backupRestores.completedAt))
			.limit(1);
		const [link] = await tx
			.select()
			.from(schema.databaseAssociations)
			.where(eq(schema.databaseAssociations.websiteId, restored?.backendId ?? site.id));
		if (!link) throw new ControlError('database_instance_required');
		return { type: 'website', website_id: site.id, database: await logical(link.databaseId) };
	}
	if (policy.resourceType === 'volume') {
		const [volume] = await tx
			.select()
			.from(dockerResources)
			.where(
				and(
					eq(dockerResources.id, policy.resourceId),
					eq(dockerResources.serverId, policy.serverId),
					eq(dockerResources.kind, 'volume'),
					isNull(dockerResources.deletedAt),
				),
			);
		if (!volume) throw new ControlError('forbidden');
		return { type: 'volume', volume_id: volume.id };
	}
	if (policy.resourceType === 'configuration') {
		if (policy.resourceId !== policy.serverId) throw new ControlError('forbidden');
		const tables = {
			servers: schema.servers,
			resources: schema.dockerResources,
			websites: schema.websites,
			domains: schema.websiteDomains,
			databaseInstances: schema.databaseInstances,
			databases: schema.managedDatabases,
			databaseUsers: schema.databaseUsers,
			grants: schema.databaseGrants,
			associations: schema.databaseAssociations,
			databaseSecrets: schema.databaseCredentials,
			hosting: schema.hostingInfrastructure,
			repositories: schema.backupRepositories,
			destinations: schema.backupDestinations,
			backupSecrets: schema.backupSecrets,
			policies: schema.backupPolicies,
			settings: schema.settings,
			securityInstallations: schema.securityInstallations,
			securityPolicies: schema.securityPolicies,
			securityCredentials: schema.securityCredentials,
		};
		const state: Record<string, unknown> = {};
		for (const [name, table] of Object.entries(tables)) {
			const rows = await tx.select().from(table).limit(1001);
			if (rows.length > 1000) throw new ControlError('validation_error');
			state[name] = rows;
		}
		const bundle = {
			format: 'syscraft-recovery-v1',
			schemaVersion: 10,
			createdAt: new Date().toISOString(),
			agentVersion: SYSCRAFT_VERSION,
			state,
		};
		if (Buffer.byteLength(JSON.stringify(bundle)) > 524288)
			throw new ControlError('validation_error');
		return { type: 'configuration', server_id: policy.serverId, bundle };
	}
	throw new ControlError('validation_error');
}
export async function saveBackupPolicy(
	value: import('@syscraft/api-contract').BackupPolicyInput,
	actor: string,
) {
	await administrator(actor);
	const input = (await import('@syscraft/api-contract')).backupPolicySchema.parse(value);
	const next = (await import('./backup-schedule')).nextBackupRun(
		input.cron,
		input.timezone,
		new Date(),
	);
	const { repository: repo } = await repository(input.repositoryId);
	return database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		await assertRepositoryIdle(tx, repo.id);
		const id = input.id ?? crypto.randomUUID();
		const policy = {
			id,
			serverId: repo.serverId,
			repositoryId: repo.id,
			name: input.name,
			resourceType: input.source.resourceType,
			resourceId: input.source.resourceId,
			databaseId: input.source.resourceType === 'database' ? input.source.resourceId : null,
			websiteId: input.source.resourceType === 'website' ? input.source.resourceId : null,
			volumeResourceId:
				input.source.resourceType === 'volume' ? input.source.resourceId : null,
			cron: input.cron,
			timezone: input.timezone,
			consistency: input.consistency,
			retention: input.retention,
			limits: input.limits,
			enabled: input.enabled,
			nextRunAt: next,
			createdBy: actor,
			updatedAt: new Date(),
		};
		await sourceForBackup(tx, {
			...policy,
			createdAt: new Date(),
			lastRunAt: null,
			consecutiveFailures: 0,
		});
		if (input.id) {
			const [existing] = await tx
				.select()
				.from(backupPolicies)
				.where(eq(backupPolicies.id, id));
			if (
				!existing ||
				existing.repositoryId !== repo.id ||
				existing.resourceId !== policy.resourceId
			)
				throw new ControlError('forbidden');
			await tx.update(backupPolicies).set(policy).where(eq(backupPolicies.id, id));
		} else await tx.insert(backupPolicies).values(policy);
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'backup_policy.save',
			resourceType: 'backup_policy',
			resourceId: id,
			result: 'saved',
		});
		return { id, nextRunAt: next.toISOString() };
	});
}
async function reserveBackup(
	tx: Transaction,
	policy: typeof backupPolicies.$inferSelect,
	key: string,
	actor: string,
	window: Date,
) {
	const [active] = await tx
		.select()
		.from(backupRuns)
		.where(
			and(
				eq(backupRuns.resourceId, policy.resourceId),
				sql`${backupRuns.status} IN ('Pending','Running','Interrupted')`,
			),
		);
	if (active) throw new ControlError('conflict');
	const source = await sourceForBackup(tx, policy),
		runId = crypto.randomUUID();
	const operation = await queueRepositoryOperation(
		tx,
		policy.repositoryId,
		{
			command: 'backup',
			source,
			policy_id: policy.id,
			run_id: runId,
			consistency: policy.consistency,
		},
		key,
		actor,
		fingerprint({ policyId: policy.id, window: window.toISOString() }),
		'backup_create',
		{
			backupTransition: {
				kind: 'backup',
				runId,
				policyId: policy.id,
				resourceId: policy.resourceId,
			},
		},
	);
	// Limits are frozen with this operation, not read again while it runs.
	const { unseal } = await import('./operation-security');
	const body = unseal(operation.payload!) as {
		request: { spec: { limits: typeof policy.limits } };
	};
	body.request.spec.limits = policy.limits;
	await tx
		.update(operations)
		.set({ payload: seal(body) })
		.where(eq(operations.id, operation.id));
	await tx.insert(backupRuns).values({
		id: runId,
		policyId: policy.id,
		repositoryId: policy.repositoryId,
		resourceId: policy.resourceId,
		operationId: operation.id,
		window,
		status: 'Pending',
	});
	return operation;
}
export async function requestBackup(
	value: import('zod').infer<typeof import('@syscraft/api-contract').backupRequestSchema>,
	actor: string,
) {
	await administrator(actor);
	const input = (await import('@syscraft/api-contract')).backupRequestSchema.parse(value);
	const row = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [old] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (old) {
			const [run] = await tx
				.select()
				.from(backupRuns)
				.where(eq(backupRuns.operationId, old.id));
			if (old.requestedBy !== actor || run?.policyId !== input.policyId)
				throw new ControlError('validation_error');
			return old;
		}
		const [policy] = await tx
			.select()
			.from(backupPolicies)
			.where(eq(backupPolicies.id, input.policyId));
		if (!policy) throw new ControlError('not_found');
		if (
			policy.consistency === 'offline' &&
			policy.resourceType !== 'database' &&
			policy.resourceType !== 'configuration' &&
			!input.acknowledgeDowntime
		)
			throw new ControlError('validation_error');
		return reserveBackup(tx, policy, input.idempotencyKey, actor, new Date());
	});
	ensureWorker();
	return publicOperation(row);
}
export async function scheduleBackups(now = new Date()) {
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const due = await tx
			.select()
			.from(backupPolicies)
			.where(
				and(eq(backupPolicies.enabled, true), sql`${backupPolicies.nextRunAt} <= ${now}`),
			)
			.orderBy(backupPolicies.nextRunAt)
			.limit(10)
			.for('update', { skipLocked: true });
		for (const policy of due) {
			const next = (await import('./backup-schedule')).nextBackupRun(
				policy.cron,
				policy.timezone,
				now,
			);
			const [previous] = await tx
				.select()
				.from(backupRuns)
				.where(
					and(
						eq(backupRuns.policyId, policy.id),
						eq(backupRuns.window, policy.nextRunAt),
					),
				);
			await tx
				.update(backupPolicies)
				.set({ nextRunAt: next, updatedAt: now })
				.where(eq(backupPolicies.id, policy.id));
			if (previous) continue;
			// A catch-up creates at most one run per policy; never replay every missed interval.
			const [actor] = await tx.select().from(user).where(eq(user.id, policy.createdBy));
			const [busy] = await tx
				.select()
				.from(operations)
				.where(
					and(
						eq(operations.serverId, policy.serverId),
						sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
					),
				);
			const allowed = actor
				? await (await import('./rbac')).hasPermission(actor.id, 'backups.manage')
				: false;
			if (!allowed || busy) {
				await tx.insert(backupRuns).values({
					id: crypto.randomUUID(),
					policyId: policy.id,
					repositoryId: policy.repositoryId,
					resourceId: policy.resourceId,
					window: policy.nextRunAt,
					status: 'Skipped',
					errorCode: !allowed ? 'forbidden' : 'backup_busy',
					completedAt: now,
				});
				await tx.insert(auditEvents).values({
					id: crypto.randomUUID(),
					actor: policy.createdBy,
					action: 'backup.skipped',
					resourceType: policy.resourceType,
					resourceId: policy.resourceId,
					result: 'Skipped',
				});
				continue;
			}
			await reserveBackup(
				tx,
				policy,
				crypto.randomUUID(),
				policy.createdBy,
				policy.nextRunAt,
			);
		}
	});
}

export async function recordWebsiteRestore(
	tx: Transaction,
	id: string,
	status: string,
	verified: boolean,
	restoredResourceId?: string,
) {
	const terminal = ['Succeeded', 'Failed', 'Interrupted', 'Cancelled'].includes(status);
	const [restore] = await tx
		.update(backupRestores)
		.set({
			status,
			startedAt: sql`coalesce(${backupRestores.startedAt}, now())`,
			...(terminal ? { completedAt: new Date() } : {}),
			...(verified ? { verification: { level: 'restore_tested' } } : {}),
		})
		.where(eq(backupRestores.operationId, id))
		.returning();
	if (!restore) return;
	if (status === 'Succeeded' && !verified) throw new ControlError('agent_unavailable');
	if (
		status === 'Succeeded' &&
		restore.mode === 'overwrite' &&
		(!restoredResourceId || restoredResourceId !== restore.targetResourceId)
	)
		throw new ControlError('agent_unavailable');
	if (verified) {
		await tx
			.update(backupSnapshots)
			.set({ verification: 'restore_tested', verifiedAt: new Date() })
			.where(eq(backupSnapshots.id, restore.snapshotId));
	}
}

export async function cancelBackupReservation(
	tx: Transaction,
	operation: Pick<typeof operations.$inferSelect, 'id' | 'type' | 'payload'>,
) {
	const { id } = operation;
	const [restore] = await tx
		.update(backupRestores)
		.set({ status: 'Cancelled', completedAt: new Date() })
		.where(eq(backupRestores.operationId, id))
		.returning();
	if (restore?.targetResourceId && operation.type === 'backup_restore_database') {
		const stagingId =
			restore.mode === 'overwrite'
				? z
						.object({ backupTransition: z.object({ databaseStageId: z.uuid() }) })
						.parse(unseal(operation.payload!)).backupTransition.databaseStageId
				: restore.targetResourceId;
		await tx
			.update(managedDatabases)
			.set({ desiredState: 'deleted', observedState: 'deleted', deletedAt: new Date() })
			.where(eq(managedDatabases.id, stagingId));
		await tx
			.update(databaseUsers)
			.set({ status: 'deleted', deletedAt: new Date() })
			.where(eq(databaseUsers.id, componentId(stagingId, 'restore-account')));
	}
	await tx
		.update(backupRuns)
		.set({ status: 'Cancelled', completedAt: new Date() })
		.where(eq(backupRuns.operationId, id));
}
export async function backupSources() {
	const schema = await import('./db/schema'),
		db = database().db;
	const volumes = await db
		.select({
			id: dockerResources.id,
			name: dockerResources.name,
			serverId: dockerResources.serverId,
		})
		.from(dockerResources)
		.where(and(eq(dockerResources.kind, 'volume'), isNull(dockerResources.deletedAt)));
	const sites = await db
		.select({
			id: schema.websites.id,
			name: schema.websites.name,
			serverId: schema.websites.serverId,
		})
		.from(schema.websites)
		.innerJoin(
			schema.databaseAssociations,
			eq(schema.databaseAssociations.websiteId, schema.websites.id),
		)
		.where(isNull(schema.websites.deletedAt));
	const databases = await db
		.select({
			id: schema.managedDatabases.id,
			name: schema.managedDatabases.name,
			serverId: schema.databaseInstances.serverId,
		})
		.from(schema.managedDatabases)
		.innerJoin(
			schema.databaseInstances,
			eq(schema.databaseInstances.id, schema.managedDatabases.instanceId),
		)
		.where(
			and(
				isNull(schema.managedDatabases.deletedAt),
				isNull(schema.databaseInstances.deletedAt),
				eq(schema.databaseInstances.purpose, 'hosting'),
			),
		);
	const hosts = await db.select({ id: servers.id, name: servers.name }).from(servers);
	return [
		...volumes.map((v) => ({ ...v, type: 'volume' as const })),
		...sites.map((v) => ({ ...v, type: 'website' as const })),
		...databases.map((v) => ({ ...v, type: 'database' as const })),
		...hosts.map((v) => ({ ...v, serverId: v.id, type: 'configuration' as const })),
	];
}
