import type {
	ContainerDetails,
	ContainerLogs,
	ContainerStats,
	LiveContainer,
} from '@syscraft/api-contract';
import { getInfrastructure, getLiveContainer, getLiveLogs } from './infrastructure.functions';
import type { MockService } from './mock/service';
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
export class MockContainerProvider implements ContainerProvider {
	constructor(
		private service: MockService,
		private serverId: string,
	) {}
	async list(): Promise<LiveContainer[]> {
		return this.service
			.list('containers')
			.filter((row) => row.serverId === this.serverId)
			.map((row) => ({
				id: row.id,
				name: row.name,
				image: row.config.image ?? 'Demo image',
				state: row.status.toLowerCase(),
				status: `Demo · ${row.status}`,
				created: Date.parse(row.created) / 1000,
				ports: [],
				labels: { 'syscraft.demo': 'true' },
				health: null,
			}));
	}
	async get(id: string) {
		const row = this.service.get(id);
		if (!row || row.kind !== 'containers' || row.serverId !== this.serverId)
			throw new Error('Demo container not found');
		const detail: ContainerDetails = {
			id: row.id,
			name: row.name,
			image: row.config.image ?? 'Demo image',
			state: {
				status: row.status,
				running: row.status === 'Running',
				started_at: null,
				health: null,
			},
			environment: [],
			labels: { 'syscraft.demo': 'true' },
			restart_policy: null,
			networks: [],
			mounts: [],
			limits: { memory_bytes: null, nano_cpus: null },
		};
		return { detail, stats: null };
	}
	async getLogs(id: string, tail: number): Promise<ContainerLogs> {
		await this.get(id);
		return {
			entries: [
				{
					stream: 'console',
					message: `Demo log preview (${tail} requested lines). No live container was queried.`,
				},
			],
			truncated: false,
		};
	}
}

export function containerProvider(
	mode: 'demo' | 'live',
	serverId: string,
	service?: MockService,
): ContainerProvider {
	if (mode === 'live') return new AgentContainerProvider(serverId);
	if (!service) throw new Error('Demo provider requires a mock service');
	return new MockContainerProvider(service, serverId);
}
