import type {
	ContainerDetails,
	ContainerLogs,
	ContainerStats,
	LiveContainer,
} from '@syscraft/api-contract';
import { getInfrastructure, getLiveContainer, getLiveLogs } from './infrastructure.functions';
export const keys = {
	overview: ['infrastructure', 'overview'] as const,
	server: (id: string) => ['infrastructure', 'server', id] as const,
	container: (serverId: string, id: string) =>
		['infrastructure', 'container', serverId, id] as const,
};
export function unwrap<T>(result: {
	data: T | null;
	error: { code: string; requestId: string } | null;
}): T {
	if (result.error || result.data === null)
		throw new Error(
			`${result.error?.code.replaceAll('_', ' ') ?? 'Unavailable'} · Request ${result.error?.requestId ?? 'unknown'}`,
		);
	return result.data;
}
export interface ContainerProvider {
	list(): Promise<LiveContainer[]>;
	get(id: string): Promise<{ detail: ContainerDetails; stats: ContainerStats | null }>;
	getLogs(id: string, tail: number): Promise<ContainerLogs>;
}
export class AgentContainerProvider implements ContainerProvider {
	constructor(private serverId: string) {}
	async list() {
		const row = unwrap(await getInfrastructure()).servers.find(
			(row) => row.server.id === this.serverId,
		);
		if (!row || row.docker.state !== 'available') throw new Error('Docker unavailable');
		return row.docker.containers;
	}
	async get(id: string) {
		return unwrap(await getLiveContainer({ data: { serverId: this.serverId, id } }));
	}
	async getLogs(id: string, tail: number) {
		return unwrap(await getLiveLogs({ data: { serverId: this.serverId, id, tail } }));
	}
}
