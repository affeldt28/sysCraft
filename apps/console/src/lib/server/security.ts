import '@tanstack/react-start/server-only';
import { managedSecurityObservationSchema, securityObservationSchema } from '@ferrix/api-contract';
import { agentQuery } from './agent';
import { database } from './db';
import { servers } from './db/schema';

// Authorization is applied by the server action before any enrolled agent is contacted.
export async function securityOverview(requestId: string) {
	const hosts = await database().db.select().from(servers);
	return Promise.all(
		hosts.map(async (host) => {
			try {
				const managed = await agentQuery(
					host.endpointRef,
					`/api/v1/security/${host.id}`,
					managedSecurityObservationSchema,
					requestId,
				).catch(() => null);
				const observation = await agentQuery(
					host.endpointRef,
					'/api/v1/security',
					securityObservationSchema,
					requestId,
				);
				return {
					serverId: host.id,
					name: host.name,
					state: 'available' as const,
					observation,
					managed,
				};
			} catch {
				return {
					serverId: host.id,
					name: host.name,
					state: 'unavailable' as const,
					observation: null,
					managed: null,
				};
			}
		}),
	);
}
