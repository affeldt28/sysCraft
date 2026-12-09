import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { type SecurityCommand, securityCommandSchema } from '@syscraft/api-contract';
import { and, eq, ne, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { database } from './db';
import {
	auditEvents,
	dockerResources,
	operations,
	securityCredentials,
	securityInstallations,
	user,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { componentId, ensureWorker, publicOperation } from './operations';
import { decryptSecuritySecret, encryptSecuritySecret } from './security-secrets';
export async function commandSecurity(
	value: SecurityCommand,
	actor: string,
	requestId: string = crypto.randomUUID(),
) {
	const input = securityCommandSchema.parse(value);
	const [administrator] = await database().db.select().from(user).where(eq(user.id, actor));
	if (administrator?.role !== 'admin') throw new ControlError('forbidden');
	const host = await server(input.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const hash = fingerprint(input),
		resourceId = componentId(host.id, 'security');
	const result = await database().db.transaction(async (tx) => {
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
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.serverId, host.id),
					...(input.command === 'recover' ? [ne(operations.id, input.recoveryOf)] : []),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('conflict');
		if (input.command === 'recover') {
			const [prior] = await tx
				.select()
				.from(operations)
				.where(eq(operations.id, input.recoveryOf));
			if (
				!prior ||
				prior.serverId !== host.id ||
				prior.resourceType !== 'security' ||
				!prior.manualIntervention
			)
				throw new ControlError('forbidden');
		}
		const [resource] = await tx
			.select()
			.from(dockerResources)
			.where(eq(dockerResources.id, resourceId));
		if (
			resource &&
			(resource.serverId !== host.id ||
				resource.serverIdentity !== identity ||
				resource.projectId !== host.id)
		)
			throw new ControlError('forbidden');
		// This is a control-plane reservation, never proof of Engine ownership; the agent verifies its journal.
		if (!resource)
			await tx.insert(dockerResources).values({
				id: resourceId,
				serverId: host.id,
				serverIdentity: identity,
				projectId: host.id,
				kind: 'security',
				name: `CrowdSec · ${host.name}`,
			});
		if (input.command === 'rotate_key') {
			const { securityPolicies } = await import('./db/schema');
			const [policy] = await tx
				.select()
				.from(securityPolicies)
				.where(
					and(
						eq(securityPolicies.id, componentId(host.id, 'security-policy')),
						eq(securityPolicies.serverId, host.id),
					),
				);
			if (!policy || policy.revision !== input.expectedRevision)
				throw new ControlError('conflict');
		}
		const id = crypto.randomUUID();
		let key = input.command === 'install' ? randomBytes(32).toString('hex') : null;
		if (
			input.command === 'configure' ||
			input.command === 'recover' ||
			input.command === 'rotate_key'
		) {
			const installationId = componentId(host.id, 'security-installation');
			const [credential] = await tx
				.select()
				.from(securityCredentials)
				.where(
					and(
						eq(securityCredentials.installationId, installationId),
						eq(securityCredentials.purpose, 'traefik_bouncer'),
					),
				);
			if (!credential) throw new ControlError('forbidden');
			key = decryptSecuritySecret(
				credential.envelope,
				installationId,
				'traefik_bouncer',
			).credential;
		}
		if (key) {
			const installationId = componentId(host.id, 'security-installation');
			await tx
				.insert(securityInstallations)
				.values({
					id: installationId,
					serverId: host.id,
					ownership: 'managed',
					desired: true,
				})
				.onConflictDoNothing();
			const [installation] = await tx
				.select()
				.from(securityInstallations)
				.where(eq(securityInstallations.id, installationId));
			if (!installation || installation.ownership !== 'managed')
				throw new ControlError('forbidden');
			const [credential] = await tx
				.select()
				.from(securityCredentials)
				.where(
					and(
						eq(securityCredentials.installationId, installationId),
						eq(securityCredentials.purpose, 'traefik_bouncer'),
					),
				);
			if (credential)
				key = decryptSecuritySecret(
					credential.envelope,
					installationId,
					'traefik_bouncer',
				).credential;
			else
				await tx.insert(securityCredentials).values({
					id: crypto.randomUUID(),
					installationId,
					purpose: 'traefik_bouncer',
					envelope: encryptSecuritySecret({
						subjectId: installationId,
						purpose: 'traefik_bouncer',
						credential: key,
					}),
				});
			await tx
				.update(securityInstallations)
				.set({ desired: true, updatedAt: new Date() })
				.where(eq(securityInstallations.id, installationId));
		}
		const rotatedKey = input.command === 'rotate_key' ? randomBytes(32).toString('hex') : null;
		const [row] = await tx
			.insert(operations)
			.values({
				id,
				type: `security_${input.command}`,
				resourceType: 'security',
				resourceId,
				serverId: host.id,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal({
					id,
					resource_id: resourceId,
					project_id: host.id,
					server_identity: identity,
					docker_id: null,
					request: {
						action: 'security_operation',
						spec: {
							server_id: host.id,
							request:
								input.command === 'rotate_key'
									? {
											command: 'rotate_key',
											bouncer_key: key,
											new_bouncer_key: rotatedKey,
											expected_revision: input.expectedRevision,
											acknowledge_restart: input.acknowledgeRestart,
										}
									: input.command === 'recover'
										? {
												command: 'recover',
												recovery_of: input.recoveryOf,
												acknowledge_restart: input.acknowledgeRestart,
												bouncer_key: key,
											}
										: input.command === 'configure'
											? {
													command: 'configure',
													policy: input.policy,
													expected_revision: input.expectedRevision,
													exclusions: input.exclusions,
													protected_sites: input.protectedSites,
													protect_all: input.protectAll,
													acknowledge_restart: input.acknowledgeRestart,
													bouncer_key: key,
												}
											: input.command === 'install'
												? { command: 'install', bouncer_key: key }
												: input.command === 'block'
													? {
															command: 'block',
															target: input.target,
															seconds: input.seconds,
															reason: input.reason,
															acknowledge_broad:
																input.acknowledgeBroad,
														}
													: {
															command: 'remove',
															decision_operation:
																input.decisionOperation,
														},
						},
					},
				}),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `security.${input.command}`,
			resourceType: 'security',
			resourceId,
			result: 'Pending',
			metadata: { operationId: id, serverId: host.id, requestId },
		});
		return row!;
	});
	ensureWorker();
	return publicOperation(result);
}

export async function applySecurityResult(
	tx: Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0],
	row: typeof operations.$inferSelect,
	receipt: { status: string; result?: unknown; manual_intervention?: boolean },
) {
	const { z } = await import('zod');
	const result = z
		.object({
			steps: z.array(z.string().max(100)).max(32).optional(),
			security_command: z.literal('applied').optional(),
		})
		.strict()
		.safeParse(receipt.result);
	if (
		receipt.status === 'Succeeded' &&
		(!result.success || result.data.security_command !== 'applied')
	)
		throw new ControlError('agent_unavailable');
	if (result.success)
		await tx.update(operations).set({ result: result.data }).where(eq(operations.id, row.id));
	const deploymentOperation = [
		'security_install',
		'security_configure',
		'security_rotate_key',
		'security_recover',
	].includes(row.type);
	const terminalFailure =
		['Failed', 'TimedOut'].includes(receipt.status) || Boolean(receipt.manual_intervention);
	if (deploymentOperation && (terminalFailure || receipt.status === 'Succeeded')) {
		const { desc } = await import('drizzle-orm');
		const { servers } = await import('./db/schema');
		const [host] = await tx
			.select({ name: servers.name })
			.from(servers)
			.where(eq(servers.id, row.serverId));
		if (host) {
			let repeated = false;
			if (terminalFailure) {
				const recent = await tx
					.select({ status: operations.status, manual: operations.manualIntervention })
					.from(operations)
					.where(
						and(
							eq(operations.serverId, row.serverId),
							eq(operations.resourceType, 'security'),
							ne(operations.id, row.id),
						),
					)
					.orderBy(desc(operations.createdAt))
					.limit(2);
				repeated = recent.some(
					(entry) => ['Failed', 'TimedOut'].includes(entry.status) || entry.manual,
				);
			}
			await (await import('./security-notifications')).recordSecurityOperationNotice(
				tx,
				row.serverId,
				host.name,
				terminalFailure,
				repeated,
			);
		}
	}
	if (receipt.status !== 'Succeeded' || !row.payload) return;
	const body = (await import('./operation-security')).unseal(row.payload) as {
		request: { spec: { request: Record<string, unknown> } };
	};
	const request = body.request.spec.request;
	if (row.type === 'security_rotate_key') {
		const key = z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.parse(request.new_bouncer_key);
		const installationId = componentId(row.serverId, 'security-installation');
		const updated = await tx
			.update(securityCredentials)
			.set({
				envelope: encryptSecuritySecret({
					subjectId: installationId,
					purpose: 'traefik_bouncer',
					credential: key,
				}),
				rotatedAt: new Date(),
			})
			.where(
				and(
					eq(securityCredentials.installationId, installationId),
					eq(securityCredentials.purpose, 'traefik_bouncer'),
				),
			)
			.returning();
		if (updated.length !== 1) throw new ControlError('agent_unavailable');
	}
	if (row.type === 'security_recover') {
		const previous = z.uuid().parse(request.recovery_of);
		await tx
			.update(operations)
			.set({ manualIntervention: false, payload: null })
			.where(
				and(
					eq(operations.id, previous),
					eq(operations.serverId, row.serverId),
					eq(operations.resourceId, row.resourceId),
				),
			);
	}
	if (row.type === 'security_configure') {
		const { securityPolicySchema } = await import('@syscraft/api-contract');
		const policy = securityPolicySchema.parse(request.policy);
		const revision =
			z.number().int().nonnegative().max(1000000).parse(request.expected_revision) + 1;
		const { securityPolicies } = await import('./db/schema');
		await tx
			.insert(securityPolicies)
			.values({
				id: componentId(row.serverId, 'security-policy'),
				serverId: row.serverId,
				name: policy.name,
				configuration: policy,
				revision,
				createdBy: row.requestedBy,
			})
			.onConflictDoUpdate({
				target: securityPolicies.id,
				set: { name: policy.name, configuration: policy, revision, updatedAt: new Date() },
			});
	}
}
