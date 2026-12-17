import type {
	ContainerDetails,
	ContainerLogs,
	ContainerStats,
	LiveContainer,
} from '@syscraft/api-contract';
import { getInfrastructure, getLiveContainer, getLiveLogs } from './infrastructure.functions';
export const POLL_INTERVAL_MS = 30000;
export const STALE_AFTER_MS = 60000;

export const keys = {
	overview: ['infrastructure', 'overview'] as const,
	server: (id: string) => ['infrastructure', 'server', id] as const,
	container: (serverId: string, id: string) =>
		['infrastructure', 'container', serverId, id] as const,
	preferences: ['preferences'] as const,
	fleet: ['fleet'] as const,
	fleetOverview: ['fleet', 'overview'] as const,
	fleetOperations: ['fleet', 'operations'] as const,
	databaseInstances: ['database-instances'] as const,
	databaseCatalog: ['database-catalog'] as const,
	backups: ['backups'] as const,
	backupSources: ['backup-sources'] as const,
	websites: ['websites'] as const,
	website: (id: string) => ['website', id] as const,
	projects: ['projects'] as const,
	github: ['github'] as const,
	githubRepositories: (installationId?: string) =>
		installationId
			? (['github-repositories', installationId] as const)
			: (['github-repositories'] as const),
	securityObservation: ['security-observation'] as const,
	securityHistory: ['security-history'] as const,
	securityWebsites: ['security-websites'] as const,
	dockerOperations: ['docker-operations'] as const,
	dockerOwnership: ['docker-ownership'] as const,
	dockerInventory: ['docker-inventory'] as const,
	maintenanceOverview: ['maintenance', 'overview'] as const,
	notifications: ['system-notifications'] as const,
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
