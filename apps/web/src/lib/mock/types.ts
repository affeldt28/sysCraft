export type Kind = 'websites' | 'containers' | 'servers' | 'databases';
export type ResourceStatus = 'Running' | 'Stopped' | 'Connected' | 'Unavailable' | 'Deploying';
export interface Resource {
	id: string;
	kind: Kind;
	name: string;
	status: ResourceStatus;
	created: string;
	serverId: string;
	cpu: number;
	memory: number;
	disk: number;
	config: Record<string, string>;
}
export interface Domain {
	id: string;
	websiteId: string;
	hostname: string;
	primary: boolean;
}
export interface Backup {
	id: string;
	sourceId: string;
	sourceName: string;
	kind: Kind;
	size: string;
	created: string;
	status: 'Completed' | 'Creating' | 'Restoring';
	storageId: string;
}
export interface Activity {
	id: string;
	timestamp: string;
	type: string;
	resource: string;
	resourceId?: string;
	kind?: Kind;
	actor: string;
	result: 'Success' | 'Info';
	details: string;
}
export interface Notice {
	id: string;
	title: string;
	message: string;
	category: string;
	read: boolean;
	href: string;
}
export interface Decision {
	id: string;
	ip: string;
	category: string;
	duration: string;
	created: string;
}
export interface Account {
	id: string;
	name: string;
	email: string;
	role: string;
	databaseId?: string;
}
export interface Schedule {
	id: string;
	name: string;
	sourceId: string;
	frequency: string;
	retention: string;
	enabled: boolean;
	storageId: string;
}
export interface Storage {
	id: string;
	name: string;
	type: string;
	path: string;
}
export interface Settings {
	appName: string;
	language: string;
	dateFormat: string;
	timeFormat: string;
	name: string;
	email: string;
	collapsed: boolean;
	protection: boolean;
	detection: string;
	telemetry: boolean;
	logRetention: string;
}
export interface PhpInstallation {
	id: string;
	serverId: string;
	version: string;
	isDefault: boolean;
	status: 'Installed' | 'Installing' | 'Removing';
}
export const phpCatalog = ['8.4', '8.3', '8.2'] as const;
export interface DatabaseServer {
	id: string;
	name: string;
	serverId: string;
	engine: 'MariaDB' | 'PostgreSQL';
	version: string;
	hostname: string;
	port: string;
}
export interface MockState {
	databaseServers: DatabaseServer[];
	php: PhpInstallation[];
	tokens: { id: string; label: string; scope: string; value: string }[];
	resources: Resource[];
	domains: Domain[];
	backups: Backup[];
	activity: Activity[];
	notifications: Notice[];
	decisions: Decision[];
	accounts: Account[];
	schedules: Schedule[];
	storage: Storage[];
	services: Record<string, Record<string, boolean>>;
	settings: Settings;
}
export type ResourceInput = Pick<Resource, 'name' | 'serverId' | 'config'>;
export const kinds: Kind[] = ['websites', 'containers', 'servers', 'databases'];
export const labels: Record<Kind, string> = {
	websites: 'Website',
	containers: 'Container',
	servers: 'Server',
	databases: 'Database',
};
