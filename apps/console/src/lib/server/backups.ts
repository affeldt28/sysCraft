import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import {
	backupRepositoryCommandSchema,
	backupRepositoryCreateSchema,
	backupResultSchema,
} from '@ferrix/api-contract';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	decryptBackupSecret,
	encryptBackupSecret,
	generateRepositoryPassword,
} from './backup-secrets';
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
	dockerResources,
	operations,
	servers,
	user,
} from './db/schema';
import { enrollments } from './enrollment';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
export type Transaction = Parameters<
	Parameters<ReturnType<typeof database>['db']['transaction']>[0]
>[0];
export async function administrator(actor: string) {
	const [row] = await database()
		.db.select({ role: user.role })
		.from(user)
		.where(eq(user.id, actor));
	if (row?.role !== 'admin') throw new ControlError('forbidden');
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
		identity = enrollments(process.env)[host.endpointRef]?.identity;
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
	const identity = enrollments(process.env)[host.endpointRef]?.identity;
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
		if (input.command === 'check' || input.command === 'check_data')
			request = { command: 'check', full_data: input.command === 'check_data' };
		else if (input.command === 'inspect' || input.command === 'stats')
			request = { command: input.command };
		else if (input.command === 'retention_preview' && input.policyId) {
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
				command: 'retention_preview',
				resource_id: policy.resourceId,
				policy_id: policy.id,
				retention: policy.retention,
			};
		} else throw new ControlError('validation_error');
		return queueRepositoryOperation(
			tx,
			input.repositoryId,
			request,
			input.idempotencyKey,
			actor,
			hash,
			`backup_repository_${input.command}`,
		);
	});
	ensureWorker();
	return publicOperation(row);
}
export async function backupOverview() {
	ensureWorker();
	const rows = await database()
		.db.select({
			repository: backupRepositories,
			destination: backupDestinations,
			serverName: servers.name,
		})
		.from(backupRepositories)
		.innerJoin(backupDestinations, eq(backupDestinations.id, backupRepositories.destinationId))
		.innerJoin(servers, eq(servers.id, backupRepositories.serverId));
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
		policies: await database()
			.db.select()
			.from(backupPolicies)
			.orderBy(desc(backupPolicies.createdAt)),
		runs: await database()
			.db.select()
			.from(backupRuns)
			.orderBy(desc(backupRuns.createdAt))
			.limit(100),
		snapshots: (
			await database()
				.db.select()
				.from(backupSnapshots)
				.where(isNull(backupSnapshots.forgottenAt))
				.orderBy(desc(backupSnapshots.createdAt))
				.limit(100)
		).map(({ metadata: _metadata, ...row }) => row),
		restores: (
			await database()
				.db.select()
				.from(backupRestores)
				.orderBy(desc(backupRestores.createdAt))
				.limit(100)
		).map(({ verification: _verification, ...row }) => row),
		reviews: await database()
			.db.select()
			.from(backupRetentionReviews)
			.orderBy(desc(backupRetentionReviews.createdAt))
			.limit(30),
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
}
export async function exportRepositoryRecovery(id: string, confirmName: string, actor: string) {
	await administrator(actor);
	const { repository: repo, destination } = await repository(id);
	if (confirmName !== repo.name) throw new ControlError('validation_error');
	const spec = await repositorySpec(id);
	const host = await server(repo.serverId),
		identity = enrollments(process.env)[host.endpointRef]?.identity;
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
		format: 'ferrix-repository-recovery-v1',
		repositoryId: id,
		repositoryIdentifier: repo.repositoryIdentifier,
		serverId: repo.serverId,
		agentIdentity: identity,
		namespace: `ferrix/${createHash('sha256').update(identity).digest('hex')}/${id}`,
		relativeLocalPath: `repositories/${id}`,
		destination: destination.configuration,
		password: spec.password,
		accessKey: spec.access_key,
		secretKey: spec.secret_key,
		warning:
			'Sensitive recovery material. Store offline separately from Ferrix. Local repositories do not survive loss of their server.',
	};
}
