import '@tanstack/react-start/server-only';
import { securityObservationSchema } from '@ferrix/api-contract';
import { agentQuery } from './agent';
import { database } from './db';
import { servers } from './db/schema';

// Authorization is applied by the server action before any enrolled agent is contacted.
export async function securityOverview(requestId: string) {
	const hosts = await database().db.select().from(servers);
	return Promise.all(
		hosts.map(async (host) => {
			try {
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
				};
			} catch {
				return {
					serverId: host.id,
					name: host.name,
					state: 'unavailable' as const,
					observation: null,
				};
			}
		}),
	);
}
