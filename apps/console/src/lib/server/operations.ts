import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import {
	agentIdentitySchema,
	databaseInstanceObservationSchema,
	type OperationInput,
	operationInputSchema,
	receiptSchema,
	websiteObservationSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { agentQuery, requestAgent } from './agent';
import { resolveAgentIdentity } from './agent-credentials';
import { database, initializeDatabase } from './db';
import {
	auditEvents,
	databaseInstances,
	dockerResources,
	operations,
	servers,
	user,
	websiteComponents,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';

export function componentId(id: string, role: string) {
	const bytes = createHash('sha256')
		.update(`syscraft-hosting-v1/${id}/${role}`)
		.digest()
		.subarray(0, 16);
	bytes[6] = (bytes[6]! & 15) | 128;
	bytes[8] = (bytes[8]! & 63) | 128;
	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function agentOperationBody(payload: string) {
	const {
		controlTransition: _transition,
		backupTransition: _backup,
		cloneImportPlan: _clone,
		...body
	} = unseal(payload) as Record<string, unknown>;
	return JSON.stringify(body);
}
export const publicOperation = (row: typeof operations.$inferSelect) => ({
	id: row.id,
	type: row.type,
	resourceType: row.resourceType,
	resourceId: row.resourceId,
	serverId: row.serverId,
	requestedBy: row.requestedBy,
	status: row.status,
	progress: row.progress,
	failedStep:
		typeof row.result?.failed_step === 'string' ? row.result.failed_step.slice(0, 100) : null,
	steps: Array.isArray(row.result?.steps)
		? row.result.steps
				.filter((v): v is string => typeof v === 'string')
				.map((v) => v.slice(0, 100))
				.slice(0, 32)
		: [],
	errorCode: row.errorCode,
	safeMessage: row.safeMessage,
	manualIntervention: row.manualIntervention,
	createdAt: row.createdAt.toISOString(),
	startedAt: row.startedAt?.toISOString() ?? null,
	completedAt: row.completedAt?.toISOString() ?? null,
});
export async function history(serverId?: string, actorId?: string) {
	ensureWorker();
	let allowedWebsiteIds: 'all' | string[] = 'all';
	if (actorId) {
		const { hasPermission, accessibleWebsiteIds } = await import('./rbac');
		if (!(await hasPermission(actorId, 'infrastructure.read'))) {
			allowedWebsiteIds = await accessibleWebsiteIds(actorId, 'websites.read');
			if (allowedWebsiteIds !== 'all' && allowedWebsiteIds.length === 0) return [];
		}
	}
	const rows = await database()
		.db.select({
			operation: operations,
			actorName: user.name,
			serverName: servers.name,
			resourceName: dockerResources.name,
		})
		.from(operations)
		.innerJoin(user, eq(user.id, operations.requestedBy))
		.innerJoin(servers, eq(servers.id, operations.serverId))
		.innerJoin(dockerResources, eq(dockerResources.id, operations.resourceId))
		.where(
			and(
				serverId ? eq(operations.serverId, serverId) : undefined,
				allowedWebsiteIds === 'all'
					? undefined
					: and(
							eq(operations.resourceType, 'website'),
							inArray(operations.resourceId, allowedWebsiteIds),
						),
			),
		)
		.orderBy(desc(operations.createdAt))
		.limit(100);
	return rows.map((row) => ({
		...publicOperation(row.operation),
		actorName: row.actorName,
		serverName: row.serverName,
		resourceName: row.resourceName,
	}));
}
export async function ownedResources(serverId?: string) {
	return database()
		.db.select()
		.from(dockerResources)
		.where(
			and(
				isNull(dockerResources.deletedAt),
				serverId ? eq(dockerResources.serverId, serverId) : undefined,
			),
		);
}
export async function enqueue(value: OperationInput, actor: string) {
	const input = operationInputSchema.parse(value),
		hash = fingerprint(input);
	const existing = await database()
		.db.select()
		.from(operations)
		.where(eq(operations.idempotencyKey, input.idempotencyKey));
	if (existing[0]) {
		if (existing[0].fingerprint !== hash || existing[0].requestedBy !== actor)
			throw new ControlError('validation_error');
		ensureWorker();
		return publicOperation(existing[0]);
	}
	const host = await server(input.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	await agentQuery(host.endpointRef, '/api/v1/status', agentIdentitySchema, crypto.randomUUID());
	const kind = input.request.action.split('_')[0]!;
	const creating = ['container_create', 'volume_create', 'network_create', 'image_pull'].includes(
		input.request.action,
	);
	const id = crypto.randomUUID(),
		resourceId = creating ? crypto.randomUUID() : input.resourceId;
	if (!resourceId) throw new ControlError('validation_error');
	const name =
		'config' in input.request
			? input.request.config.name
			: 'name' in input.request
				? input.request.name
				: 'reference' in input.request
					? input.request.reference
					: resourceId;
	const result = await database().db.transaction(async (tx) => {
		// Serialize admission, including name reservations and per-resource operation locks.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor)
				throw new ControlError('validation_error');
			return duplicate;
		}
		if (creating) {
			const [conflict] = await tx
				.select()
				.from(dockerResources)
				.where(
					and(
						eq(dockerResources.serverId, host.id),
						eq(dockerResources.kind, kind),
						eq(dockerResources.name, name),
						isNull(dockerResources.deletedAt),
					),
				);
			if (conflict) throw new ControlError('validation_error');
			await tx.insert(dockerResources).values({
				id: resourceId,
				serverId: host.id,
				serverIdentity: identity,
				projectId: host.id,
				kind,
				name,
			});
		}
		const [resource] = await tx
			.select()
			.from(dockerResources)
			.where(
				and(
					eq(dockerResources.id, resourceId),
					eq(dockerResources.serverId, host.id),
					isNull(dockerResources.deletedAt),
				),
			);
		if (
			!resource ||
			resource.kind !== kind ||
			resource.serverIdentity !== identity ||
			(!creating && !resource.dockerId)
		)
			throw new ControlError('forbidden');
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, resourceId),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('validation_error');
		const body = {
			id,
			resource_id: resourceId,
			project_id: resource.projectId,
			server_identity: identity,
			docker_id: resource.dockerId,
			request: input.request,
		};
		if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 65536)
			throw new ControlError('validation_error');
		const [row] = await tx
			.insert(operations)
			.values({
				id,
				type: input.request.action,
				resourceType: kind,
				resourceId,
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
			action: input.request.action,
			resourceType: kind,
			resourceId,
			result: 'Pending',
			metadata: { operationId: id, serverId: host.id },
		});
		return row!;
	});
	ensureWorker();
	return publicOperation(result);
}
const globals = globalThis as typeof globalThis & {
	__sysCraftWorker?: ReturnType<typeof setInterval>;
	__sysCraftWorkerBusy?: boolean;
};
export function ensureWorker() {
	if (globals.__sysCraftWorker) return;
	globals.__sysCraftWorker = setInterval(() => {
		void tick().catch((error) => {
			void import('./logger').then(({ logEvent }) =>
				logEvent('warn', 'syscraft-worker', 'worker_tick_failed', { error }),
			);
		});
	}, 1000);
	globals.__sysCraftWorker.unref();
	void tick().catch((error) => {
		void import('./logger').then(({ logEvent }) =>
			logEvent('warn', 'syscraft-worker', 'worker_initial_tick_failed', { error }),
		);
	});
}
export async function stopWorker(timeoutMs = 10_000) {
	if (globals.__sysCraftWorker) {
		clearInterval(globals.__sysCraftWorker);
		delete globals.__sysCraftWorker;
	}
	const deadline = Date.now() + timeoutMs;
	while (globals.__sysCraftWorkerBusy && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
export async function tick() {
	if (globals.__sysCraftWorkerBusy) return;
	globals.__sysCraftWorkerBusy = true;
	try {
		await initializeDatabase();
		await (await import('./github')).drainGithubPushes();
		await (await import('./backups')).scheduleBackups();
		await (await import('./maintenance')).scheduleMaintenance();
		(await import('./security-sync')).scheduleSecuritySync();
		(await import('./certificate-monitor')).scheduleCertificateMonitoring();
		(await import('./php-versions')).schedulePhpReleaseMonitoring();
		(await import('./host-packages')).scheduleHostPackages();
		const owner = crypto.randomUUID();
		const claimed = await database().db.transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(operations)
				.where(
					sql`(${operations.status} = 'Pending' OR ${operations.status} = 'Running') AND (${operations.leaseUntil} IS NULL OR ${operations.leaseUntil} < NOW())`,
				)
				.orderBy(operations.createdAt)
				.limit(1)
				.for('update', { skipLocked: true });
			if (!row) return null;
			const [updated] = await tx
				.update(operations)
				.set({
					status: 'Running',
					startedAt: row.startedAt ?? new Date(),
					leaseOwner: owner,
					leaseUntil: new Date(Date.now() + 30000),
					attempts: row.attempts + 1,
				})
				.where(eq(operations.id, row.id))
				.returning();
			return updated!;
		});
		if (!claimed) return;
		const row = claimed;
		if (row.startedAt && Date.now() - row.startedAt.getTime() > 600000) {
			await database()
				.db.update(operations)
				.set({
					status: 'Interrupted',
					manualIntervention: true,
					errorCode: 'operation_deadline',
					safeMessage:
						'Operation deadline exceeded. Recheck actual state before continuing.',
					completedAt: new Date(),
					leaseOwner: null,
					leaseUntil: null,
				})
				.where(and(eq(operations.id, row.id), eq(operations.leaseOwner, owner)));
			return;
		}
		try {
			const { assertActorAuthorizedForOperation } = await import('./rbac');
			await assertActorAuthorizedForOperation(
				row.requestedBy,
				row.resourceType,
				row.resourceId,
				row.type,
			);
			const host = await server(row.serverId);
			await agentQuery(host.endpointRef, '/api/v1/status', agentIdentitySchema, row.id);
			if (!row.payload) throw new ControlError('internal_error');
			const body = agentOperationBody(row.payload);
			const receipt = receiptSchema.parse(
				await requestAgent(
					host.endpointRef,
					'/api/v1/docker/operations',
					row.id,
					process.env,
					10000,
					{ body },
				),
			);
			if (receipt.id !== row.id || receipt.resource_id !== row.resourceId)
				throw new ControlError('agent_unavailable');
			const terminal = ['Succeeded', 'Failed', 'Cancelled', 'Interrupted'].includes(
				receipt.status,
			);
			await database().db.transaction(async (tx) => {
				const [lease] = await tx
					.select()
					.from(operations)
					.where(and(eq(operations.id, row.id), eq(operations.leaseOwner, owner)))
					.for('update');
				if (!lease) return;
				await tx
					.update(operations)
					.set({
						status: receipt.status,
						...(row.resourceType === 'database_instance' &&
						databaseInstanceObservationSchema.safeParse(receipt.result).success
							? { result: databaseInstanceObservationSchema.parse(receipt.result) }
							: row.resourceType === 'database_instance' &&
									receipt.result &&
									typeof receipt.result === 'object' &&
									Array.isArray((receipt.result as { steps?: unknown }).steps)
								? {
										result: {
											steps: (receipt.result as { steps: unknown[] }).steps
												.filter((v): v is string => typeof v === 'string')
												.slice(0, 32)
												.map((v) => v.slice(0, 100)),
										},
									}
								: {}),
						...(row.resourceType === 'website' &&
						receipt.result &&
						typeof receipt.result === 'object'
							? {
									result: {
										steps: (receipt.result as { steps?: unknown }).steps,
										failed_step: (receipt.result as { failed_step?: unknown })
											.failed_step,
										...(['git_deploy', 'git_rollback'].includes(row.type)
											? {
													commit_sha: (
														receipt.result as { commit_sha?: unknown }
													).commit_sha,
													image_tag: (
														receipt.result as { image_tag?: unknown }
													).image_tag,
													image_digest: (
														receipt.result as { image_digest?: unknown }
													).image_digest,
													build_status: (
														receipt.result as { build_status?: unknown }
													).build_status,
													deployment_status: (
														receipt.result as {
															deployment_status?: unknown;
														}
													).deployment_status,
													log_excerpt:
														typeof (
															receipt.result as {
																log_excerpt?: unknown;
															}
														).log_excerpt === 'string'
															? (
																	receipt.result as {
																		log_excerpt: string;
																	}
																).log_excerpt.slice(0, 65536)
															: null,
												}
											: {}),
									},
								}
							: {}),
						progress: receipt.progress,
						attempts: 0,
						errorCode: receipt.code,
						safeMessage: receipt.code?.replaceAll('_', ' ') ?? null,
						manualIntervention: receipt.manual_intervention,
						leaseOwner: null,
						leaseUntil: new Date(Date.now() + 2000),
						...(terminal
							? {
									completedAt: new Date(),
									...(receipt.manual_intervention ||
									receipt.status === 'Interrupted'
										? {}
										: { payload: null }),
								}
							: {}),
					})
					.where(eq(operations.id, row.id));
				if (
					row.resourceType === 'database_instance' &&
					row.type.startsWith('database_instance_')
				) {
					const observed = databaseInstanceObservationSchema.safeParse(receipt.result);
					await tx
						.update(databaseInstances)
						.set({
							updatedAt: new Date(),
							...(observed.success
								? { observedState: observed.data.state }
								: receipt.status === 'Failed'
									? { observedState: 'failed' }
									: {}),
							...(row.type === 'database_instance_delete' &&
							receipt.status === 'Succeeded'
								? { deletedAt: new Date(), desiredState: 'deleted' }
								: {}),
							...(row.type === 'database_instance_stop' &&
							receipt.status === 'Succeeded'
								? { desiredState: 'stopped' }
								: {}),
							...(['database_instance_start', 'database_instance_restart'].includes(
								row.type,
							) && receipt.status === 'Succeeded'
								? { desiredState: 'present' }
								: {}),
						})
						.where(eq(databaseInstances.id, row.resourceId));
					if (
						row.type === 'database_instance_resources' &&
						receipt.status === 'Succeeded' &&
						row.payload
					) {
						const spec = (
							unseal(row.payload) as {
								request: {
									spec: {
										configuration: { cpu_cores: number; memory_mib: number };
									};
								};
							}
						).request.spec;
						await tx
							.update(databaseInstances)
							.set({
								cpuCores: spec.configuration.cpu_cores,
								memoryMib: spec.configuration.memory_mib,
							})
							.where(eq(databaseInstances.id, row.resourceId));
					}
				}
				if (
					row.resourceType === 'database_instance' &&
					row.type.startsWith('database_') &&
					!row.type.startsWith('database_instance_') &&
					terminal &&
					row.payload
				) {
					const { applyDatabaseTransition } = await import('./database-transitions');
					await applyDatabaseTransition(
						tx,
						row.payload,
						receipt.status === 'Succeeded',
						row.resourceId,
					);
				}

				if (row.resourceType === 'security')
					await (await import('./security-management')).applySecurityResult(
						tx,
						row,
						receipt,
					);
				if (row.resourceType === 'backup_repository') {
					await (await import('./backups')).applyBackupResult(tx, row, receipt);
					if (row.type === 'backup_clone_export' && terminal) {
						await (await import('./cloning')).finishCrossServerCloneExport(
							tx,
							row,
							receipt,
						);
					}
				}
				if (row.resourceType === 'website') {
					if (
						row.type === 'website_domain' &&
						terminal &&
						!receipt.manual_intervention &&
						['Succeeded', 'Failed'].includes(receipt.status) &&
						row.payload
					)
						await finishDomainReservation(
							tx,
							row.resourceId,
							row.payload,
							receipt.status === 'Succeeded',
						);
					if (
						['website_deploy', 'staging_create', 'website_clone'].includes(row.type) &&
						terminal
					) {
						await (await import('./database-websites')).finishWebsiteDatabase(
							tx,
							row.resourceId,
							receipt.status === 'Succeeded',
						);
					}
					if (['git_deploy', 'git_rollback'].includes(row.type) && terminal) {
						await (await import('./git-deployments')).finishGitDeployment(
							tx,
							row,
							receipt,
						);
					}
					if (
						['website_wordpress', 'website_container_maintenance'].includes(row.type) &&
						terminal
					) {
						await (await import('./maintenance')).finishMaintenanceOperation(
							tx,
							row,
							receipt,
						);
					}
					if (row.type === 'website_delete' && receipt.status === 'Succeeded')
						await tx
							.delete(websiteDomains)
							.where(eq(websiteDomains.websiteId, row.resourceId));
					const observation = websiteObservationSchema.safeParse(receipt.result);
					if (row.type === 'website_deploy') {
						await (await import('./backups')).recordWebsiteRestore(
							tx,
							row.id,
							receipt.status,
							receipt.status === 'Succeeded' &&
								observation.success &&
								observation.data.steps.includes('wordpress_restore_verified'),
							observation.success ? observation.data.restored_resource_id : undefined,
						);
					}
					if (observation.success) {
						for (const [role, kind, dockerId] of [
							['runtime', 'container', observation.data.container_id],
							['files', 'volume', observation.data.volume_id],
							['network', 'network', observation.data.network_id],
							['database', 'database', observation.data.database_name],
						] as const) {
							if (!dockerId) continue;
							await tx
								.insert(websiteComponents)
								.values({
									id: `${row.resourceId}:${role}`,
									resourceId: componentId(
										row.resourceId,
										role === 'runtime' ? 'wordpress' : role,
									),
									websiteId: row.resourceId,
									role,
									kind,
									dockerId,
									retained:
										role === 'files'
											? observation.data.retained_data
											: role === 'database'
												? observation.data.retained_database
												: false,
								})
								.onConflictDoUpdate({
									target: websiteComponents.id,
									set: {
										dockerId,
										retained:
											role === 'files'
												? observation.data.retained_data
												: role === 'database'
													? observation.data.retained_database
													: false,
									},
								});
						}
					}

					await tx
						.update(websites)
						.set({
							provisioningStatus: receipt.status,
							updatedAt: new Date(),
							...(receipt.status === 'Succeeded' &&
							['staging_create', 'staging_refresh', 'staging_promote'].includes(
								row.type,
							)
								? { lastSyncedAt: new Date() }
								: {}),
							...(observation.success
								? {
										observation: observation.data,
										observedState: observation.data.status,
										runtime: observation.data.runtime,
										...(receipt.status === 'Succeeded' &&
										[
											'website_deploy',
											'staging_create',
											'website_clone',
											'staging_promote',
											'git_deploy',
											'git_rollback',
										].includes(row.type)
											? { lastDeploymentAt: new Date() }
											: {}),
									}
								: {}),
						})
						.where(eq(websites.id, row.resourceId));
				}
				if (
					receipt.status === 'Failed' &&
					!receipt.manual_intervention &&
					!receipt.docker_id &&
					['container_create', 'volume_create', 'network_create', 'image_pull'].includes(
						row.type,
					)
				)
					await tx
						.update(dockerResources)
						.set({ deletedAt: new Date() })
						.where(eq(dockerResources.id, row.resourceId));
				if (receipt.docker_id)
					await tx
						.update(dockerResources)
						.set({ dockerId: receipt.docker_id, digest: receipt.digest })
						.where(eq(dockerResources.id, row.resourceId));
				if (
					receipt.status === 'Succeeded' &&
					row.type.endsWith('_delete') &&
					(row.resourceType !== 'database_instance' ||
						row.type === 'database_instance_delete')
				)
					await tx
						.update(dockerResources)
						.set({ deletedAt: new Date() })
						.where(eq(dockerResources.id, row.resourceId));
				if (
					terminal &&
					receipt.status === 'Succeeded' &&
					row.resourceType === 'database_instance' &&
					row.payload
				) {
					const body = unseal(row.payload) as {
						request: { spec: { recovery_of?: string } };
					};
					if (body.request.spec.recovery_of)
						await tx
							.update(operations)
							.set({
								manualIntervention: false,
								payload: null,
								safeMessage: 'Recovered by a verified follow-up operation.',
							})
							.where(
								and(
									eq(operations.id, body.request.spec.recovery_of),
									eq(operations.resourceId, row.resourceId),
								),
							);
				}
				if (terminal) {
					const { logEvent } = await import('./logger');
					logEvent(
						receipt.status === 'Succeeded' ? 'info' : 'warn',
						'syscraft-worker',
						'operation_finished',
						{
							requestId: row.id,
							operationId: row.id,
							serverId: row.serverId,
							operation: row.type,
							result: receipt.status,
							errorCode: receipt.code,
						},
					);
					await tx.insert(auditEvents).values({
						id: crypto.randomUUID(),
						actor: row.requestedBy,
						action: row.type,
						resourceType: row.resourceType,
						resourceId: row.resourceId,
						result: receipt.status,
						metadata: {
							operationId: row.id,
							serverId: row.serverId,
							manualIntervention: receipt.manual_intervention,
						},
					});
				}
			});
		} catch (error) {
			const transient =
				error instanceof ControlError &&
				['agent_unavailable', 'docker_unavailable', 'request_timeout', 'conflict'].includes(
					error.code,
				);
			const code = error instanceof ControlError ? error.code : 'internal_error';
			const { logEvent } = await import('./logger');
			logEvent('warn', 'syscraft-worker', 'operation_dispatch_error', {
				requestId: row.id,
				operationId: row.id,
				serverId: row.serverId,
				operation: row.type,
				errorCode: code,
			});
			// A lost response is ambiguous: redispatch only the identical operation ID to the agent journal.
			const retry =
				transient &&
				(row.attempts < 5 || (row.resourceType === 'website' && code === 'conflict'));
			await database()
				.db.update(operations)
				.set({
					status: retry ? 'Running' : 'Interrupted',
					errorCode: code,
					safeMessage: retry
						? code === 'conflict' && row.resourceType === 'website'
							? 'The agent is processing another job; waiting to dispatch this operation.'
							: 'Connection unavailable; reconciling the same operation.'
						: 'Operation interrupted. Inspect actual resources before starting another operation.',
					manualIntervention: !retry,
					leaseOwner: null,
					leaseUntil: new Date(Date.now() + Math.min(30000, 1000 * 2 ** row.attempts)),
					...(!retry ? { completedAt: new Date() } : {}),
				})
				.where(and(eq(operations.id, row.id), eq(operations.leaseOwner, owner)));
		}
	} finally {
		globals.__sysCraftWorkerBusy = false;
	}
}

export async function reconcileOperation(id: string, actor: string) {
	const { requirePermission } = await import('./rbac');
	await requirePermission(actor, 'infrastructure.manage');
	await database().db.transaction(async (tx) => {
		const [row] = await tx.select().from(operations).where(eq(operations.id, id)).for('update');
		if (!row || !row.payload || !row.manualIntervention)
			throw new ControlError('validation_error');
		if (
			row.resourceType === 'database_instance' &&
			[
				'database_rotate_password',
				'database_permissions',
				'database_instance_deploy',
			].includes(row.type)
		) {
			const [active] = await tx
				.select({ id: operations.id })
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, row.resourceId),
						sql`${operations.status} IN ('Pending','Running')`,
					),
				);
			if (active) throw new ControlError('conflict');
			const original = unseal(row.payload) as {
				id: string;
				request: { spec: { command: string; recovery_of?: string } };
			};
			const id = crypto.randomUUID();
			original.id = id;
			original.request.spec.command =
				row.type === 'database_instance_deploy' ? 'deploy' : 'recover';
			original.request.spec.recovery_of = row.id;
			await tx.insert(operations).values({
				id,
				type: row.type,
				resourceType: row.resourceType,
				resourceId: row.resourceId,
				serverId: row.serverId,
				requestedBy: actor,
				idempotencyKey: crypto.randomUUID(),
				fingerprint: fingerprint(original),
				payload: seal(original),
			});
			await tx.insert(auditEvents).values({
				id: crypto.randomUUID(),
				actor,
				action: 'database.recover',
				resourceType: row.resourceType,
				resourceId: row.resourceId,
				result: 'Pending',
				metadata: { operationId: id, recoveryOf: row.id },
			});
			return;
		}

		await tx
			.update(operations)
			.set({
				status: 'Running',
				startedAt: new Date(),
				completedAt: null,
				manualIntervention: false,
				attempts: 0,
				leaseOwner: null,
				leaseUntil: null,
			})
			.where(eq(operations.id, id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'operation.reconcile',
			resourceType: row.resourceType,
			resourceId: row.resourceId,
			result: 'Pending',
			metadata: { operationId: id, serverId: row.serverId },
		});
	});
	ensureWorker();
	return { id };
}

async function finishDomainReservation(
	tx: Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0],
	websiteId: string,
	payload: string,
	succeeded: boolean,
) {
	const { domain_change: change } = (
		unseal(payload) as {
			request: {
				spec: {
					domain_change: {
						action: NonNullable<
							import('@syscraft/api-contract').WebsiteCommand['domainChange']
						>['action'];
						hostname: string;
					};
				};
			};
		}
	).request.spec;
	if (succeeded && ['request_certificate', 'disable_tls'].includes(change.action))
		await tx
			.update(websiteDomains)
			.set({
				tlsRequested: change.action === 'request_certificate',
				certificateInspection: null,
				certificateCheckClaimedAt: null,
			})
			.where(
				and(
					eq(websiteDomains.websiteId, websiteId),
					eq(websiteDomains.hostname, change.hostname),
				),
			);

	if (change.action === 'promote' && succeeded) {
		await tx
			.update(websiteDomains)
			.set({ primary: false })
			.where(and(eq(websiteDomains.websiteId, websiteId), eq(websiteDomains.primary, true)));
		const [promoted] = await tx
			.update(websiteDomains)
			.set({ primary: true })
			.where(
				and(
					eq(websiteDomains.websiteId, websiteId),
					eq(websiteDomains.hostname, change.hostname),
				),
			)
			.returning();
		if (!promoted) throw new ControlError('conflict');
		await tx
			.update(websites)
			.set({ primaryDomain: change.hostname })
			.where(eq(websites.id, websiteId));
	}
	if ((change.action === 'remove' && succeeded) || (change.action === 'add' && !succeeded))
		await tx
			.delete(websiteDomains)
			.where(
				and(
					eq(websiteDomains.websiteId, websiteId),
					eq(websiteDomains.hostname, change.hostname),
					eq(websiteDomains.primary, false),
				),
			);
}

export async function cancelOperation(id: string, actor: string) {
	await database().db.transaction(async (tx) => {
		const [row] = await tx.select().from(operations).where(eq(operations.id, id)).for('update');
		// Only undispatched work can be cancelled. A running Docker mutation cannot be undone by cancelling HTTP.
		if (!row || row.status !== 'Pending' || row.leaseOwner)
			throw new ControlError('validation_error');
		await tx
			.update(operations)
			.set({ status: 'Cancelled', completedAt: new Date(), payload: null })
			.where(eq(operations.id, id));

		if (row.resourceType === 'security' && row.type === 'security_install') {
			const { securityInstallations } = await import('./db/schema');
			await tx
				.update(securityInstallations)
				.set({ desired: false, updatedAt: new Date() })
				.where(eq(securityInstallations.serverId, row.serverId));
		}
		if (row.resourceType === 'backup_repository' || row.type === 'website_deploy')
			await (await import('./backups')).cancelBackupReservation(tx, row);
		if (row.resourceType === 'database_instance') {
			if (row.type === 'database_instance_deploy') {
				await tx
					.update(databaseInstances)
					.set({
						desiredState: 'deleted',
						observedState: 'deleted',
						deletedAt: new Date(),
						updatedAt: new Date(),
					})
					.where(eq(databaseInstances.id, row.resourceId));
				await tx
					.update(dockerResources)
					.set({ deletedAt: new Date() })
					.where(eq(dockerResources.id, row.resourceId));
			} else if (!row.type.startsWith('database_instance_') && row.payload) {
				await (await import('./database-transitions')).cancelDatabaseReservation(
					tx,
					row.payload,
					row.resourceId,
				);
			}
		}
		if (row.type === 'website_domain' && row.payload)
			await finishDomainReservation(tx, row.resourceId, row.payload, false);
		if (row.resourceType === 'website')
			await tx
				.update(websites)
				.set({ provisioningStatus: 'Cancelled', updatedAt: new Date() })
				.where(eq(websites.id, row.resourceId));
		if (
			['container_create', 'volume_create', 'network_create', 'image_pull'].includes(row.type)
		)
			await tx
				.update(dockerResources)
				.set({ deletedAt: new Date() })
				.where(
					and(eq(dockerResources.id, row.resourceId), isNull(dockerResources.dockerId)),
				);
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'operation.cancel',
			resourceType: row.resourceType,
			resourceId: row.resourceId,
			result: 'Cancelled',
			metadata: { operationId: id, serverId: row.serverId },
		});
	});
	return { id };
}
