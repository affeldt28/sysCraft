import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { type WebsiteClone, websiteCloneSchema } from '@syscraft/api-contract';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { repository, repositorySpec } from './backups';
import { managedWebsiteDatabase } from './database-websites';
import { database } from './db';
import {
	auditEvents,
	backupDestinations,
	backupPolicies,
	backupRepositories,
	backupRuns,
	databaseInstances,
	dockerResources,
	hostingInfrastructure,
	operations,
	servers,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { ensureWorker } from './operations';
import {
	defaultStagingSafetyConfig,
	sourceManagedDatabaseForAgent,
	toAgentStagingSafety,
	toPublicStagingConfig,
} from './staging';
import { decodeWebsiteSecrets, publicWebsite, website, websiteBody } from './websites';

const CLONE_EXPORT_LIMITS = {
	timeout_seconds: 480,
	temporary_bytes: 10_737_418_240,
	upload_kib: 0,
	download_kib: 0,
};

type Transaction = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

export async function listCloneRepositories(sourceServerId: string, tx?: Transaction) {
	const db = tx ?? database().db;
	const rows = await db
		.select({
			id: backupRepositories.id,
			name: backupRepositories.name,
			health: backupRepositories.health,
			configuration: backupDestinations.configuration,
		})
		.from(backupRepositories)
		.innerJoin(backupDestinations, eq(backupRepositories.destinationId, backupDestinations.id))
		.where(eq(backupRepositories.serverId, sourceServerId));

	return rows
		.filter(
			(row) =>
				row.configuration.type === 's3' &&
				(row.health === 'ready' || row.health === 'checked'),
		)
		.map((row) => ({
			id: row.id,
			name: row.name,
			health: row.health,
			bucket: row.configuration.type === 's3' ? row.configuration.bucket : '',
			region: row.configuration.type === 's3' ? row.configuration.region : '',
		}));
}

export async function listCloneServers() {
	const db = database().db;
	const allServers = await db.select().from(servers);
	const readyDbServers = await db
		.select({ serverId: databaseInstances.serverId })
		.from(databaseInstances)
		.where(
			and(
				eq(databaseInstances.engine, 'mariadb'),
				eq(databaseInstances.purpose, 'hosting'),
				eq(databaseInstances.observedState, 'ready'),
				isNull(databaseInstances.deletedAt),
			),
		);
	const dbServerSet = new Set(readyDbServers.map((r) => r.serverId));
	return allServers.map((host) => ({
		id: host.id,
		name: host.name,
		hostname: host.hostname,
		hasHostingDatabase: dbServerSet.has(host.id),
	}));
}

export async function cloneWebsite(value: WebsiteClone, actor: string) {
	const input = websiteCloneSchema.parse(value);
	const source = await website(input.sourceWebsiteId);
	if (
		source.type !== 'wordpress' ||
		source.runtime.type !== 'wordpress' ||
		source.desiredState === 'deleted' ||
		source.deletedAt !== null ||
		!source.lastDeploymentAt
	) {
		throw new ControlError('validation_error');
	}
	const sourceHost = await server(source.serverId);
	const targetHost = await server(input.targetServerId);
	const sourceIdentity = await resolveAgentIdentity(sourceHost.endpointRef);
	const targetIdentity =
		input.targetServerId === source.serverId
			? sourceIdentity
			: await resolveAgentIdentity(targetHost.endpointRef);
	if (!sourceIdentity || !targetIdentity) throw new ControlError('agent_unavailable');

	const crossServer = input.targetServerId !== source.serverId;
	const hash = fingerprint(input);
	const sourceSecrets = decodeWebsiteSecrets(source.encryptedSecrets);

	const created = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(websites)
			.where(eq(websites.creationKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.creationFingerprint !== hash || duplicate.createdBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [dupOp] = await tx
				.select()
				.from(operations)
				.where(eq(operations.resourceId, duplicate.id));
			return { row: duplicate, operationId: dupOp?.id ?? '' };
		}

		const [sourceBusy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, source.id),
					sql`(${operations.status} IN ('Pending','Running','Waiting') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (sourceBusy) throw new ControlError('conflict');

		const [existingDomain] = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.hostname, input.hostname));
		if (existingDomain) throw new ControlError('conflict');

		let transferRepoId: string | null = null;
		if (crossServer) {
			if (input.repositoryId) {
				const selected = await repository(input.repositoryId, tx);
				if (
					selected.repository.serverId !== source.serverId ||
					selected.destination.configuration.type !== 's3' ||
					!['ready', 'checked'].includes(selected.repository.health)
				) {
					throw new ControlError('validation_error');
				}
				transferRepoId = selected.repository.id;
			} else {
				const [available] = await listCloneRepositories(source.serverId, tx);
				if (!available) throw new ControlError('validation_error');
				transferRepoId = available.id;
			}
			const [repoBusy] = await tx
				.select()
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, transferRepoId),
						sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
					),
				);
			if (repoBusy) throw new ControlError('conflict');
		}

		const id = crypto.randomUUID();
		await tx.insert(dockerResources).values({
			id,
			serverId: input.targetServerId,
			serverIdentity: targetIdentity,
			projectId: id,
			kind: 'website',
			name: input.name,
		});
		await tx
			.insert(hostingInfrastructure)
			.values({
				serverId: input.targetServerId,
				encryptedSecrets: seal({ database_password: randomBytes(32).toString('hex') }),
			})
			.onConflictDoNothing();

		const salts = Object.fromEntries(
			[
				'AUTH_KEY',
				'SECURE_AUTH_KEY',
				'LOGGED_IN_KEY',
				'NONCE_KEY',
				'AUTH_SALT',
				'SECURE_AUTH_SALT',
				'LOGGED_IN_SALT',
				'NONCE_SALT',
			].map((key) => [key, randomBytes(32).toString('hex')]),
		);

		const stagingConfig =
			input.environmentKind === 'staging'
				? toPublicStagingConfig(
						{ mode: 'none', allowedCidrs: [], blockIndexing: true },
						{ ...defaultStagingSafetyConfig, wpEnvironmentType: 'staging' },
					)
				: null;

		const [row] = await tx
			.insert(websites)
			.values({
				id,
				name: input.name,
				type: 'wordpress',
				title: input.title ?? `${source.title} (Clone)`,
				description: `Cloned from ${source.primaryDomain}`,
				primaryDomain: input.hostname,
				serverId: input.targetServerId,
				sourceWebsiteId: source.id,
				environmentKind: input.environmentKind,
				lastSyncedAt: crossServer ? null : new Date(),
				stagingConfig,
				runtime: source.runtime,
				createdBy: actor,
				creationKey: input.idempotencyKey,
				creationFingerprint: hash,
				encryptedSecrets: seal({
					database_password: randomBytes(32).toString('hex'),
					admin_password:
						sourceSecrets.admin_password.length >= 16
							? sourceSecrets.admin_password
							: randomBytes(16).toString('hex'),
					admin_username: sourceSecrets.admin_username || 'owner',
					admin_email: sourceSecrets.admin_email.includes('@')
						? sourceSecrets.admin_email
						: 'owner@example.invalid',
					language: sourceSecrets.language || 'en_US',
					salts,
				}),
			})
			.returning();

		await tx.insert(websiteDomains).values({
			hostname: input.hostname,
			websiteId: id,
			primary: true,
		});

		const [targetInfra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, input.targetServerId));
		if (!targetInfra) throw new ControlError('internal_error');

		const targetDb = await managedWebsiteDatabase(tx, row!, true);
		if (!targetDb) throw new ControlError('database_instance_required');
		const [instanceBusy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, targetDb.instance_id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
				),
			);
		if (instanceBusy) throw new ControlError('conflict');

		const cloneOpId = crypto.randomUUID();

		if (!crossServer) {
			const sourceDomains = await tx
				.select()
				.from(websiteDomains)
				.where(eq(websiteDomains.websiteId, source.id));
			const sourcePrimary = sourceDomains.find((d) => d.primary) ?? sourceDomains[0];
			const sourceOrigin = `${sourcePrimary?.tlsRequested ? 'https' : 'http'}://${source.primaryDomain}`;
			const sourceDb = await sourceManagedDatabaseForAgent(tx, source.id);
			const body = websiteBody(
				row!,
				targetIdentity,
				[input.hostname],
				targetInfra,
				cloneOpId,
				'clone',
			);
			Object.assign(body.request.spec, {
				managed_database: targetDb,
				clone_source: {
					source_website_id: source.id,
					source_managed_database: sourceDb,
					copy_files: true,
					copy_database: true,
					source_primary_url: sourceOrigin,
				},
				...(input.environmentKind === 'staging'
					? {
							staging_safety: toAgentStagingSafety({
								...defaultStagingSafetyConfig,
								wpEnvironmentType: 'staging',
							}),
						}
					: {}),
			});
			await tx.insert(operations).values({
				id: cloneOpId,
				type: 'website_clone',
				resourceType: 'website',
				resourceId: id,
				serverId: input.targetServerId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			});
			await tx.insert(auditEvents).values({
				id: crypto.randomUUID(),
				actor,
				action: 'website.clone',
				resourceType: 'website',
				resourceId: id,
				result: 'Pending',
				metadata: {
					sourceWebsiteId: source.id,
					mode: 'same_server',
					targetServerId: input.targetServerId,
					hostname: input.hostname,
				},
			});
			return { row: row!, operationId: cloneOpId };
		}

		// Cross-server clone: Step 1 exports portable snapshot from source server into shared S3 repository;
		// Step 2 stays in Waiting until Step 1 completes, then agent on target server pulls & restores it.
		const repoId = transferRepoId!;
		const sourceDb = await sourceManagedDatabaseForAgent(tx, source.id);
		const [existingPolicy] = await tx
			.select()
			.from(backupPolicies)
			.where(
				and(
					eq(backupPolicies.repositoryId, repoId),
					eq(backupPolicies.resourceId, source.id),
				),
			);
		const policyId = existingPolicy?.id ?? crypto.randomUUID();
		if (!existingPolicy) {
			await tx.insert(backupPolicies).values({
				id: policyId,
				serverId: source.serverId,
				repositoryId: repoId,
				name: `Portable clone export (${source.name})`,
				resourceType: 'website',
				resourceId: source.id,
				websiteId: source.id,
				cron: '0 0 1 1 *',
				timezone: 'UTC',
				consistency: 'best_effort',
				retention: { last: 3, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0 },
				limits: CLONE_EXPORT_LIMITS,
				enabled: false,
				nextRunAt: new Date(Date.now() + 365 * 86400_000),
				createdBy: actor,
			});
		}

		const exportOpId = crypto.randomUUID();
		const runId = crypto.randomUUID();
		const repoSpec = await repositorySpec(repoId, tx);

		const importBody = websiteBody(
			row!,
			targetIdentity,
			[input.hostname],
			targetInfra,
			cloneOpId,
			'clone',
		);
		Object.assign(importBody.request.spec, {
			managed_database: targetDb,
			...(input.environmentKind === 'staging'
				? {
						staging_safety: toAgentStagingSafety({
							...defaultStagingSafetyConfig,
							wpEnvironmentType: 'staging',
						}),
					}
				: {}),
		});

		await tx.insert(operations).values({
			id: cloneOpId,
			type: 'website_clone',
			resourceType: 'website',
			resourceId: id,
			serverId: input.targetServerId,
			requestedBy: actor,
			status: 'Waiting',
			idempotencyKey: `${input.idempotencyKey}:import`,
			fingerprint: fingerprint({ id, importOf: source.id }),
			payload: seal(importBody),
		});

		const exportPayload = {
			id: exportOpId,
			resource_id: repoId,
			project_id: repoId,
			server_identity: sourceIdentity,
			docker_id: null,
			request: {
				action: 'backup_operation',
				spec: {
					repository: repoSpec,
					limits: CLONE_EXPORT_LIMITS,
					request: {
						command: 'backup',
						source: {
							type: 'website',
							website_id: source.id,
							database: sourceDb,
						},
						policy_id: policyId,
						run_id: runId,
						consistency: 'best_effort',
					},
				},
			},
			cloneImportPlan: {
				cloneOperationId: cloneOpId,
				targetWebsiteId: id,
				sourceWebsiteId: source.id,
				sourceServerIdentity: sourceIdentity,
				repositoryId: repoId,
				policyId,
				limits: CLONE_EXPORT_LIMITS,
			},
		};

		await tx.insert(operations).values({
			id: exportOpId,
			type: 'backup_clone_export',
			resourceType: 'backup_repository',
			resourceId: repoId,
			serverId: source.serverId,
			requestedBy: actor,
			idempotencyKey: `${input.idempotencyKey}:export`,
			fingerprint: hash,
			payload: seal(exportPayload),
		});

		await tx.insert(backupRuns).values({
			id: runId,
			policyId,
			repositoryId: repoId,
			resourceId: source.id,
			operationId: exportOpId,
			window: new Date(),
			status: 'Pending',
		});

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'website.clone',
			resourceType: 'website',
			resourceId: id,
			result: 'Pending',
			metadata: {
				sourceWebsiteId: source.id,
				mode: 'cross_server',
				repositoryId: repoId,
				sourceServerId: source.serverId,
				targetServerId: input.targetServerId,
				hostname: input.hostname,
			},
		});

		return { row: row!, operationId: cloneOpId };
	});

	ensureWorker();
	return {
		website: publicWebsite(created.row),
		operationId: created.operationId,
		mode: crossServer ? ('cross_server' as const) : ('same_server' as const),
	};
}

export async function finishCrossServerCloneExport(
	tx: Transaction,
	exportRow: typeof operations.$inferSelect,
	receipt: { status: string; code?: string | null; result?: unknown },
) {
	if (!exportRow.payload) return;
	const decoded = unseal(exportRow.payload) as {
		cloneImportPlan?: {
			cloneOperationId: string;
			targetWebsiteId: string;
			sourceWebsiteId: string;
			sourceServerIdentity: string;
			repositoryId: string;
			policyId: string;
			limits: typeof CLONE_EXPORT_LIMITS;
		};
	};
	const plan = decoded.cloneImportPlan;
	if (!plan) return;

	const [importOp] = await tx
		.select()
		.from(operations)
		.where(eq(operations.id, plan.cloneOperationId))
		.for('update');
	if (!importOp || importOp.status !== 'Waiting') return;

	if (receipt.status !== 'Succeeded') {
		await tx
			.update(operations)
			.set({
				status: 'Failed',
				errorCode: receipt.code ?? 'clone_export_failed',
				safeMessage: 'Cross-server snapshot export failed before target provisioning.',
				completedAt: new Date(),
				payload: null,
			})
			.where(eq(operations.id, importOp.id));
		await tx
			.update(websites)
			.set({
				provisioningStatus: 'Failed',
				observedState: 'failed',
				updatedAt: new Date(),
			})
			.where(eq(websites.id, plan.targetWebsiteId));
		return;
	}

	if (!importOp.payload) throw new ControlError('internal_error');
	const [run] = await tx
		.select({ snapshotId: backupRuns.snapshotId })
		.from(backupRuns)
		.where(eq(backupRuns.operationId, exportRow.id));
	const snapshotId =
		run?.snapshotId ??
		(receipt.result &&
		typeof receipt.result === 'object' &&
		'snapshot' in receipt.result &&
		receipt.result.snapshot &&
		typeof receipt.result.snapshot === 'object'
			? (receipt.result.snapshot as { id?: string }).id
			: undefined);
	if (!snapshotId) throw new ControlError('agent_unavailable');

	const repoSpec = await repositorySpec(plan.repositoryId, tx);
	const body = unseal(importOp.payload) as {
		request: { spec: Record<string, unknown> };
	};
	body.request.spec.restore = {
		repository: repoSpec,
		limits: plan.limits,
		snapshot_id: snapshotId,
		resource_id: plan.sourceWebsiteId,
		policy_id: plan.policyId,
		source_server_identity: plan.sourceServerIdentity,
		clone_mode: true,
	};

	await tx
		.update(operations)
		.set({
			status: 'Pending',
			payload: seal(body),
		})
		.where(eq(operations.id, importOp.id));
}
