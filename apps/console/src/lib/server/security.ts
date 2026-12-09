import '@tanstack/react-start/server-only';
import {
	managedSecurityObservationSchema,
	securityObservationSchema,
} from '@syscraft/api-contract';
import { and, eq, sql } from 'drizzle-orm';
import { agentQuery } from './agent';
import { database } from './db';
import { dockerResources, operations, securityInstallations, servers } from './db/schema';
import { ControlError } from './errors';

// Authorization is applied by the server action before any enrolled agent is contacted.
export async function securityOverview(requestId: string) {
	const hosts = await database().db.select().from(servers);
	const installations = await database()
		.db.select()
		.from(securityInstallations)
		.where(
			and(
				eq(securityInstallations.ownership, 'managed'),
				eq(securityInstallations.desired, true),
			),
		);
	const maintenance = await database()
		.db.select({ serverId: operations.serverId })
		.from(operations)
		.where(
			and(
				eq(operations.resourceType, 'security'),
				sql`${operations.status} IN ('Pending','Running')`,
			),
		);
	return Promise.all(
		hosts.map(async (host) => {
			const [managedResult, externalResult] = await Promise.allSettled([
				agentQuery(
					host.endpointRef,
					`/api/v1/security/${host.id}`,
					managedSecurityObservationSchema,
					requestId,
				),
				agentQuery(
					host.endpointRef,
					'/api/v1/security',
					securityObservationSchema,
					requestId,
				),
			]);
			const managed = managedResult.status === 'fulfilled' ? managedResult.value : null;
			const managedError =
				managedResult.status === 'rejected' && managedResult.reason instanceof ControlError
					? managedResult.reason.code
					: null;
			const observation = externalResult.status === 'fulfilled' ? externalResult.value : null;
			let historyStored = false;
			if (managed) {
				try {
					await (await import('./security-history')).recordSecurityAlerts(
						host.id,
						managed,
					);
					const { componentId } = await import('./operations');
					const { resolveAgentIdentity } = await import('./agent-credentials');
					const resolvedIdentity = await resolveAgentIdentity(host.endpointRef);
					if (resolvedIdentity)
						await database().db.transaction(async (tx) => {
							for (const volume of managed.volumes) {
								if (volume.resource_id !== componentId(host.id, volume.role))
									continue;
								const [existing] = await tx
									.select()
									.from(dockerResources)
									.where(eq(dockerResources.id, volume.resource_id));
								if (
									existing &&
									(existing.serverId !== host.id ||
										existing.projectId !== host.id ||
										existing.serverIdentity !== resolvedIdentity ||
										existing.kind !== 'volume')
								)
									continue;
								const value = {
									id: volume.resource_id,
									serverId: host.id,
									serverIdentity: resolvedIdentity,
									projectId: host.id,
									kind: 'volume',
									name: `CrowdSec ${volume.role === 'security-config' ? 'configuration' : 'state'} · ${host.name}`,
									dockerId: volume.docker_id,
								};
								await tx
									.insert(dockerResources)
									.values(value)
									.onConflictDoUpdate({
										target: dockerResources.id,
										set: { dockerId: volume.docker_id },
									});
							}
						});
					historyStored = true;
				} catch {
					/* Keep current observations available if history storage is unavailable. */
				}
			}
			const installation = installations.find((item) => item.serverId === host.id);
			if (
				!maintenance.some((operation) => operation.serverId === host.id) &&
				((installation && (managed || installation.lastObservedAt)) ||
					managedError === 'unauthorized')
			) {
				const health = managed?.health;
				const issues: Array<import('./security-notifications').SecurityIssue> = [];
				if (!managed || !managed.lapi) issues.push('synchronization');
				if (!managed) issues.push('crowdsec_unavailable');
				if (managed && !managed.lapi) issues.push('lapi_unavailable');
				if (managedError === 'unauthorized') issues.push('agent_authentication');
				if (
					managed?.configuration &&
					(!managed.configuration.policy.remediation ||
						(health && health.middleware === 'not_configured'))
				)
					issues.push('enforcement_disabled');
				if (
					health &&
					health.middleware !== 'not_configured' &&
					health.middleware !== 'loaded'
				)
					issues.push('middleware');
				if (health?.configuration === 'drift') issues.push('configuration');
				if (health && ['unavailable', 'drift'].includes(health.acquisition))
					issues.push('acquisition');
				if (
					health &&
					['unavailable', 'configuration_drift', 'not_listening'].includes(health.appsec)
				)
					issues.push('appsec');
				if (health?.routes.some((route) => route.state === 'drift')) issues.push('route');
				const unobserved: Array<import('./security-notifications').SecurityIssue> = [
					'policy_deployment_failed',
					'repeated_failures',
				];
				if (!managed)
					unobserved.push(
						'lapi_unavailable',
						'enforcement_disabled',
						'middleware',
						'configuration',
						'acquisition',
						'route',
						'appsec',
					);
				else if (!health)
					unobserved.push(
						'enforcement_disabled',
						'middleware',
						'configuration',
						'acquisition',
						'route',
						'appsec',
					);
				else if (['unknown', 'connectivity_unverified'].includes(health.appsec))
					unobserved.push('appsec');
				try {
					await (await import('./security-notifications')).synchronizeSecurityNotices(
						host.id,
						host.name,
						issues,
						unobserved,
					);
					if (managed && installation)
						await database()
							.db.update(securityInstallations)
							.set({ lastObservedAt: new Date() })
							.where(eq(securityInstallations.id, installation.id));
				} catch {
					/* Notifications must not discard valid service observations. */
				}
			}
			return {
				serverId: host.id,
				name: host.name,
				state: managed || observation ? ('available' as const) : ('unavailable' as const),
				observation,
				managed,
				managedError,
				historyStored,
			};
		}),
	);
}
