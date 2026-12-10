import '@tanstack/react-start/server-only';
import {
	type ProxyCommand,
	proxyCommandSchema,
	proxyObservationSchema,
} from '@syscraft/api-contract';
import { and, eq, sql } from 'drizzle-orm';
import { agentQuery } from './agent';
import { resolveAgentIdentity } from './agent-credentials';
import { mapWithConcurrency } from './concurrency';
import { database } from './db';
import { auditEvents, dockerResources, operations, servers } from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { componentId, ensureWorker, publicOperation } from './operations';

export async function proxies(requestId: string) {
	const hosts = await database().db.select().from(servers);
	return mapWithConcurrency(hosts, 4, async (host) => {
		try {
			return {
				server: { id: host.id, name: host.name },
				observation: await agentQuery(
					host.endpointRef,
					`/api/v1/proxy/${host.id}`,
					proxyObservationSchema,
					requestId,
				),
				error: null,
			};
		} catch (error) {
			if (!(error instanceof ControlError)) throw error;
			return {
				server: { id: host.id, name: host.name },
				observation: null,
				error: error.code,
			};
		}
	});
}
export async function commandProxy(value: ProxyCommand, actor: string) {
	const input = proxyCommandSchema.parse(value);
	const host = await server(input.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const hash = fingerprint(input),
		resourceId = componentId(host.id, 'proxy');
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
				kind: 'proxy',
				name: `Traefik · ${host.name}`,
			});
		const id = crypto.randomUUID();
		const [row] = await tx
			.insert(operations)
			.values({
				id,
				type: `proxy_${input.command}`,
				resourceType: 'proxy',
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
						action: 'proxy_operation',
						spec: {
							server_id: host.id,
							command: input.command,
							settings: input.settings ?? null,
						},
					},
				}),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `proxy.${input.command}`,
			resourceType: 'proxy',
			resourceId,
			result: 'Pending',
			metadata: { operationId: id, serverId: host.id },
		});
		return row!;
	});
	ensureWorker();
	return publicOperation(result);
}
