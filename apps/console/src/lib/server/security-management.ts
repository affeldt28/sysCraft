import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { type SecurityCommand, securityCommandSchema } from '@ferrix/api-contract';
import { and, eq, sql } from 'drizzle-orm';
import { database } from './db';
import {
	auditEvents,
	dockerResources,
	operations,
	securityCredentials,
	securityInstallations,
	user,
} from './db/schema';
import { enrollments } from './enrollment';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { componentId, ensureWorker, publicOperation } from './operations';
import { decryptSecuritySecret, encryptSecuritySecret } from './security-secrets';
export async function commandSecurity(value: SecurityCommand, actor: string) {
	const input = securityCommandSchema.parse(value);
	const [administrator] = await database().db.select().from(user).where(eq(user.id, actor));
	if (administrator?.role !== 'admin') throw new ControlError('forbidden');
	const host = await server(input.serverId);
	const identity = enrollments(process.env)[host.endpointRef]?.identity;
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
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('conflict');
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
		const id = crypto.randomUUID();
		let key = input.command === 'install' ? randomBytes(32).toString('hex') : null;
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
								input.command === 'install'
									? { command: 'install', bouncer_key: key }
									: input.command === 'block'
										? {
												command: 'block',
												target: input.target,
												seconds: input.seconds,
												reason: input.reason,
												acknowledge_broad: input.acknowledgeBroad,
											}
										: {
												command: 'remove',
												decision_operation: input.decisionOperation,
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
			metadata: { operationId: id, serverId: host.id },
		});
		return row!;
	});
	ensureWorker();
	return publicOperation(result);
}
