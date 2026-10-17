import { seedState } from './data';
import {
	type Account,
	type Decision,
	type Kind,
	labels,
	type MockState,
	phpCatalog,
	type Resource,
	type ResourceInput,
	type Schedule,
	type Storage,
} from './types';
export const delay = (ms = 650) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const isDomain = (value: string) =>
	/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value);
export function validAddress(value: string) {
	if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value))
		return value.split('.').every((v) => Number(v) <= 255);
	return value === 'localhost' || isDomain(value);
}
export function validateResource(kind: Kind, input: ResourceInput): string | undefined {
	if (!input.name.trim()) return 'Enter a name.';
	if (input.name.length > 80) return 'Names must be 80 characters or fewer.';
	if (kind !== 'servers' && !input.serverId) return 'Select a server.';
	if (kind === 'websites' && !isDomain(input.config.domain ?? ''))
		return 'Enter a valid domain, such as studio.example.';
	if (
		kind === 'websites' &&
		input.config.runtime === 'Docker application' &&
		(!input.config.image?.trim() || /\s/.test(input.config.image))
	)
		return 'Enter a valid Docker image.';
	if (kind === 'containers') {
		if (!input.config.image?.trim() || /\s/.test(input.config.image))
			return 'Enter a container image without spaces.';
		const ports = input.config.ports?.trim();
		if (
			ports &&
			!ports.split(',').every(
				(port) =>
					/^\d+:\d+(\/(tcp|udp))?$/.test(port.trim()) &&
					port
						.trim()
						.split(/[:/]/)
						.slice(0, 2)
						.every((v) => Number(v) > 0 && Number(v) <= 65535),
			)
		)
			return 'Ports must use host:container format (1–65535), separated by commas.';
		if (
			input.config.volumes &&
			!input.config.volumes
				.split('\n')
				.every((v) => !v.trim() || /^[^:]+:\/[^:]+$/.test(v.trim()))
		)
			return 'Use source:/container/path for each volume.';
	}
	if (kind === 'servers' && !validAddress(input.config.address ?? ''))
		return 'Enter a valid hostname or IPv4 address.';
	if (kind === 'databases' && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(input.name))
		return 'Use letters, numbers, and underscores; start with a letter or underscore.';
	if (kind === 'databases' && !['MariaDB', 'PostgreSQL'].includes(input.config.engine ?? ''))
		return 'Choose a database engine.';
	for (const field of ['cpuLimit', 'memoryLimit', 'maxConnections']) {
		if (
			input.config[field] !== undefined &&
			(!Number.isFinite(Number(input.config[field])) || Number(input.config[field]) <= 0)
		)
			return 'Resource limits must be positive numbers.';
	}
	if (
		input.config.environment &&
		!input.config.environment
			.split('\n')
			.every((v) => !v.trim() || /^[A-Za-z_][A-Za-z0-9_]*=/.test(v))
	)
		return 'Environment variables must use KEY=value, one per line. Use mock values only.';
	return undefined;
}
export class MockService {
	private state: MockState;
	private listeners = new Set<() => void>();
	private sequence = 100;
	constructor(initial: MockState = seedState()) {
		this.state = structuredClone(initial);
	}
	getSnapshot = () => this.state;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	private id(prefix: string) {
		this.sequence += 1;
		return `${prefix}-${this.sequence}`;
	}
	private commit(update: (state: MockState) => void) {
		const next = structuredClone(this.state);
		update(next);
		this.state = next;
		for (const listener of this.listeners) listener();
	}
	list(kind: Kind) {
		return this.state.resources.filter((r) => r.kind === kind);
	}
	get(id: string) {
		return this.state.resources.find((r) => r.id === id);
	}
	serverName(id: string) {
		return this.get(id)?.name ?? 'Unassigned';
	}
	private event(
		state: MockState,
		type: string,
		resource: string,
		details: string,
		target?: Resource,
	) {
		state.activity.unshift({
			id: this.id('act'),
			timestamp: new Date().toISOString(),
			type,
			resource,
			actor: state.settings.name,
			result: 'Success',
			details,
			resourceId: target?.id,
			kind: target?.kind,
		});
		state.notifications.unshift({
			id: this.id('note'),
			title: `${type}: ${resource}`,
			message: details,
			category: type,
			read: false,
			href: target ? `/${target.kind}/${target.id}` : '/activity',
		});
	}
	phpVersions(serverId: string) {
		return this.state.php.filter(
			(item) => item.serverId === serverId && item.status === 'Installed',
		);
	}
	defaultPhp(serverId: string) {
		return (
			this.phpVersions(serverId).find((item) => item.isDefault)?.version ??
			this.phpVersions(serverId)[0]?.version ??
			''
		);
	}
	phpWebsites(serverId: string, version: string) {
		return this.list('websites').filter(
			(site) =>
				site.serverId === serverId &&
				['WordPress', 'PHP application'].includes(site.config.runtime ?? '') &&
				site.config.php === version,
		);
	}
	private validatePhp(input: ResourceInput) {
		if (
			['WordPress', 'PHP application'].includes(input.config.runtime ?? '') &&
			!this.phpVersions(input.serverId).some((item) => item.version === input.config.php)
		)
			throw new Error(
				'Select a PHP version installed on this server. Manage installations in PHP versions.',
			);
	}
	async installPhp(serverId: string, version: string) {
		if (!this.list('servers').some((server) => server.id === serverId))
			throw new Error('Select an existing server.');
		if (!phpCatalog.some((item) => item === version))
			throw new Error('Choose an available PHP version.');
		if (this.state.php.some((item) => item.serverId === serverId && item.version === version))
			throw new Error('This version is already installed or being installed.');
		const id = this.id('php');
		this.commit((state) => {
			state.php.push({ id, serverId, version, isDefault: false, status: 'Installing' });
		});
		await delay(900);
		this.commit((state) => {
			const item = state.php.find((item) => item.id === id);
			if (!item) return;
			item.status = 'Installed';
			item.isDefault = !state.php.some(
				(other) => other.serverId === serverId && other.isDefault,
			);
			this.event(
				state,
				'PHP installed',
				`PHP ${version}`,
				`Installation simulated on ${this.serverName(serverId)}. No packages were installed.`,
			);
		});
	}
	setDefaultPhp(id: string) {
		const current = this.state.php.find((item) => item.id === id);
		if (!current || current.status !== 'Installed')
			throw new Error('Choose an installed PHP version.');
		this.commit((state) => {
			for (const item of state.php.filter((item) => item.serverId === current.serverId))
				item.isDefault = item.id === id;
			this.event(
				state,
				'PHP default updated',
				`PHP ${current.version}`,
				'Default for new websites changed in demo state. Existing websites are unchanged.',
			);
		});
	}
	async removePhp(id: string) {
		const current = this.state.php.find((item) => item.id === id);
		if (!current || current.status !== 'Installed')
			throw new Error('This PHP installation is not available.');
		if (this.phpWebsites(current.serverId, current.version).length)
			throw new Error(
				'Move all websites using this PHP version to another installed version before removing it.',
			);
		if (current.isDefault)
			throw new Error(
				'Choose another default PHP version on this server before removing it.',
			);
		this.commit((state) => {
			const item = state.php.find((item) => item.id === id);
			if (item) item.status = 'Removing';
		});
		await delay(900);
		this.commit((state) => {
			state.php = state.php.filter((item) => item.id !== id);
			this.event(
				state,
				'PHP removed',
				`PHP ${current.version}`,
				'Removal simulated. No packages were removed.',
			);
		});
	}

	databaseServer(id: string) {
		return this.state.databaseServers.find((server) => server.id === id);
	}
	private databaseInput(input: ResourceInput): ResourceInput {
		const host = this.databaseServer(input.config.databaseServerId ?? '');
		if (!host || !this.get(host.serverId))
			throw new Error('Select an existing central database server.');
		return {
			...input,
			serverId: host.serverId,
			config: {
				databaseServerId: host.id,
				applicationId: input.config.applicationId ?? '',
				maxConnections: input.config.maxConnections ?? '100',
				engine: host.engine,
				version: host.version,
				port: host.port,
				hostname: host.hostname,
				charset: host.engine === 'PostgreSQL' ? 'UTF8' : 'utf8mb4',
				size: input.config.size ?? '0 MB',
			},
		};
	}

	async create(kind: Kind, input: ResourceInput): Promise<Resource> {
		if (kind === 'databases') input = this.databaseInput(input);
		if (kind === 'websites') this.validatePhp(input);
		const error = validateResource(kind, input);
		if (error) throw new Error(error);
		if (
			this.list(kind).some(
				(r) =>
					r.name.toLowerCase() === input.name.trim().toLowerCase() &&
					(kind !== 'databases' ||
						r.config.databaseServerId === input.config.databaseServerId),
			)
		)
			throw new Error('A resource with that name already exists.');
		if (kind !== 'servers' && !this.list('servers').some((r) => r.id === input.serverId))
			throw new Error('The selected server no longer exists.');
		if (
			kind === 'websites' &&
			this.state.domains.some((d) => d.hostname === input.config.domain)
		)
			throw new Error('That domain is already assigned.');
		await delay();
		if (kind === 'websites') this.validatePhp(input);
		const config = { ...input.config };
		if (kind === 'websites' && !['WordPress', 'PHP application'].includes(config.runtime ?? ''))
			config.php = '';
		const resource: Resource = {
			id: this.id(kind.slice(0, 3)),
			kind,
			name: input.name.trim(),
			serverId: kind === 'servers' ? '' : input.serverId,
			config,
			status: kind === 'servers' || kind === 'databases' ? 'Connected' : 'Running',
			created: new Date().toISOString(),
			cpu: 8,
			memory: 24,
			disk: 15,
		};
		this.commit((state) => {
			if (kind === 'websites') {
				state.domains.push({
					id: this.id('dom'),
					websiteId: resource.id,
					hostname: input.config.domain ?? '',
					primary: true,
				});
				if (input.config.runtime !== 'Static website') {
					const container: Resource = {
						...resource,
						id: this.id('ctr'),
						kind: 'containers',
						name: `${resource.name.toLowerCase().replace(/\W+/g, '-')}-app`,
						config: {
							image:
								input.config.image ||
								(input.config.runtime === 'WordPress'
									? `wordpress:php${input.config.php}-fpm`
									: `php:${input.config.php}-fpm`),
							ports: '8080:80',
							volumes: '',
							environment: input.config.environment ?? '',
							network: 'ferrix-web',
							cpuLimit: input.config.cpuLimit ?? '2',
							memoryLimit: input.config.memoryLimit ?? '1024',
						},
					};
					state.resources.push(container);
					resource.config.containerId = container.id;
				}
			}
			if (kind === 'servers')
				state.services[resource.id] = {
					'Ferrix agent': true,
					'Reverse proxy': true,
					'Container engine': true,
				};
			state.resources.push(resource);
			this.event(
				state,
				'Created',
				resource.name,
				kind === 'databases'
					? `Logical database created on ${this.databaseServer(config.databaseServerId ?? '')?.name}. No container was created; operation simulated.`
					: `${labels[kind]} created in demo state. No infrastructure changed.`,
				resource,
			);
		});
		return resource;
	}
	async update(id: string, input: ResourceInput) {
		const current = this.get(id);
		if (!current) throw new Error('Resource not found.');
		if (current.kind === 'databases') {
			if (input.config.databaseServerId !== current.config.databaseServerId)
				throw new Error(
					'Moving a database between central servers requires a migration and is unavailable in this prototype.',
				);
			input = this.databaseInput(input);
		}
		if (current.kind === 'websites') this.validatePhp(input);
		const error = validateResource(current.kind, input);
		if (error) throw new Error(error);
		if (
			this.list(current.kind).some(
				(r) =>
					r.id !== id &&
					r.name.toLowerCase() === input.name.trim().toLowerCase() &&
					(current.kind !== 'databases' ||
						r.config.databaseServerId === input.config.databaseServerId),
			)
		)
			throw new Error('A resource with that name already exists.');
		if (
			current.kind !== 'servers' &&
			!this.list('servers').some((r) => r.id === input.serverId)
		)
			throw new Error('Select an existing server.');
		await delay();
		if (current.kind === 'websites') this.validatePhp(input);
		this.commit((state) => {
			const resource = state.resources.find((r) => r.id === id);
			if (!resource) return;
			Object.assign(resource, {
				name: input.name.trim(),
				serverId: input.serverId,
				config: { ...input.config },
			});
			if (resource.kind === 'websites') {
				if (!['WordPress', 'PHP application'].includes(resource.config.runtime ?? ''))
					resource.config.php = '';
				const primary = state.domains.find((d) => d.websiteId === id && d.primary);
				if (primary) resource.config.domain = primary.hostname;
				const container = state.resources.find((r) => r.id === resource.config.containerId);
				if (container) {
					container.serverId = resource.serverId;
					if (['WordPress', 'PHP application'].includes(resource.config.runtime ?? ''))
						container.config.image =
							resource.config.runtime === 'WordPress'
								? `wordpress:php${resource.config.php}-fpm`
								: `php:${resource.config.php}-fpm`;
				}
			}
			this.event(
				state,
				'Updated',
				resource.name,
				'Settings saved in this demo session.',
				resource,
			);
		});
	}
	async lifecycle(ids: string[], action: 'Start' | 'Stop' | 'Restart') {
		if (ids.some((id) => this.get(id)?.kind === 'databases'))
			throw new Error('Database lifecycle is managed by the central database server.');
		await delay();
		this.commit((state) => {
			for (const id of ids) {
				const resource = state.resources.find((r) => r.id === id);
				if (!resource || resource.kind === 'servers' || resource.kind === 'databases')
					continue;
				resource.status = action === 'Stop' ? 'Stopped' : 'Running';
				resource.cpu = action === 'Stop' ? 0 : 12;
				const associated = state.resources.find(
					(r) => r.id === resource.config.containerId,
				);
				if (associated) {
					associated.status = resource.status;
					associated.cpu = resource.cpu;
				}
				for (const site of state.resources.filter((r) => r.config.containerId === id)) {
					site.status = resource.status;
					site.cpu = resource.cpu;
				}
				this.event(
					state,
					action,
					resource.name,
					`${action} simulated; no service was contacted.`,
					resource,
				);
			}
		});
	}
	async remove(ids: string[]) {
		if (this.state.databaseServers.some((host) => ids.includes(host.serverId)))
			throw new Error(
				'This server hosts a shared database instance and cannot be removed in the prototype.',
			);
		const protectedServer = this.state.resources.find(
			(r) =>
				r.kind === 'servers' &&
				ids.includes(r.id) &&
				this.state.resources.some(
					(child) => child.serverId === r.id && !ids.includes(child.id),
				),
		);
		if (protectedServer)
			throw new Error('Move or delete this server’s resources before removing it.');
		await delay();
		this.commit((state) => {
			const removed = new Set(ids);
			for (const r of state.resources.filter((r) => ids.includes(r.id)))
				if (r.config.containerId) removed.add(r.config.containerId);
			for (const r of state.resources.filter((r) => removed.has(r.id)))
				this.event(state, 'Deleted', r.name, 'Resource removed from demo state.');
			state.resources = state.resources.filter((r) => !removed.has(r.id));
			for (const r of state.resources) {
				if (removed.has(r.config.containerId ?? '')) delete r.config.containerId;
				if (removed.has(r.config.applicationId ?? '')) r.config.applicationId = '';
			}
			state.domains = state.domains.filter((d) => !removed.has(d.websiteId));
			state.schedules = state.schedules.filter((s) => !removed.has(s.sourceId));
			state.accounts = state.accounts.filter(
				(a) => !a.databaseId || !removed.has(a.databaseId),
			);
			for (const id of removed) delete state.services[id];
			state.php = state.php.filter((item) => !removed.has(item.serverId));
		});
	}
	domain(websiteId: string, hostname: string, id?: string) {
		if (!isDomain(hostname)) throw new Error('Enter a valid domain.');
		if (this.state.domains.some((d) => d.hostname === hostname && d.id !== id))
			throw new Error('This domain is already assigned.');
		this.commit((state) => {
			const domain = state.domains.find((d) => d.id === id);
			if (domain) {
				domain.hostname = hostname;
				if (domain.primary) {
					const site = state.resources.find((r) => r.id === websiteId);
					if (site) site.config.domain = hostname;
				}
			} else
				state.domains.push({
					id: this.id('dom'),
					websiteId,
					hostname,
					primary: !state.domains.some((d) => d.websiteId === websiteId),
				});
			this.event(state, 'Domain updated', hostname, 'Simulated domain configuration saved.');
		});
	}
	primaryDomain(id: string) {
		this.commit((state) => {
			const domain = state.domains.find((d) => d.id === id);
			if (!domain) return;
			for (const d of state.domains.filter((d) => d.websiteId === domain.websiteId))
				d.primary = d.id === id;
			const site = state.resources.find((r) => r.id === domain.websiteId);
			if (site) site.config.domain = domain.hostname;
		});
	}
	removeDomain(id: string) {
		if (this.state.domains.find((d) => d.id === id)?.primary)
			throw new Error('Choose another primary domain before removing this one.');
		this.commit((state) => {
			state.domains = state.domains.filter((d) => d.id !== id);
		});
	}
	async backup(sourceId: string, storageId: string) {
		const source = this.get(sourceId);
		if (!source) throw new Error('Select an existing source.');
		if (!this.state.storage.some((s) => s.id === storageId))
			throw new Error('Select a storage destination.');
		const id = this.id('bak');
		this.commit((state) => {
			state.backups.unshift({
				id,
				sourceId,
				sourceName: source.name,
				kind: source.kind,
				size: '—',
				created: new Date().toISOString(),
				status: 'Creating',
				storageId,
			});
		});
		await delay(1000);
		this.commit((state) => {
			const backup = state.backups.find((b) => b.id === id);
			if (backup) {
				backup.status = 'Completed';
				backup.size = '128 MB';
			}
			this.event(
				state,
				'Backup simulated',
				source.name,
				'Demo record only. No data has been protected.',
				source,
			);
		});
		return id;
	}
	async restore(id: string) {
		const backup = this.state.backups.find((b) => b.id === id);
		if (!backup || !this.get(backup.sourceId))
			throw new Error('The backup source no longer exists. Restore is unavailable.');
		this.commit((state) => {
			const b = state.backups.find((b) => b.id === id);
			if (b) b.status = 'Restoring';
		});
		await delay(1000);
		this.commit((state) => {
			const b = state.backups.find((b) => b.id === id);
			if (b) b.status = 'Completed';
			this.event(
				state,
				'Restore simulated',
				backup.sourceName,
				'No files or databases were changed.',
			);
		});
	}
	deleteBackup(id: string) {
		this.commit((state) => {
			state.backups = state.backups.filter((b) => b.id !== id);
		});
	}
	saveSchedule(input: Omit<Schedule, 'id'>, id?: string) {
		if (
			!input.name.trim() ||
			!this.get(input.sourceId) ||
			!this.state.storage.some((s) => s.id === input.storageId) ||
			!Number.isInteger(Number(input.retention)) ||
			Number(input.retention) < 1
		)
			throw new Error('Choose a name, source, destination, and positive retention count.');
		this.commit((state) => {
			const item = state.schedules.find((s) => s.id === id);
			if (item) Object.assign(item, input);
			else state.schedules.push({ ...input, id: this.id('sch') });
		});
	}
	toggleSchedule(id: string) {
		this.commit((state) => {
			const s = state.schedules.find((s) => s.id === id);
			if (s) s.enabled = !s.enabled;
		});
	}
	deleteSchedule(id: string) {
		this.commit((state) => {
			state.schedules = state.schedules.filter((s) => s.id !== id);
		});
	}
	saveStorage(input: Omit<Storage, 'id'>, id?: string) {
		if (!input.name.trim() || !input.path.trim())
			throw new Error('Enter a destination name and mock path.');
		this.commit((state) => {
			const item = state.storage.find((s) => s.id === id);
			if (item) Object.assign(item, input);
			else state.storage.push({ ...input, id: this.id('store') });
		});
	}
	deleteStorage(id: string) {
		if (
			this.state.backups.some((b) => b.storageId === id) ||
			this.state.schedules.some((s) => s.storageId === id)
		)
			throw new Error('This destination is referenced by a backup or schedule.');
		this.commit((state) => {
			state.storage = state.storage.filter((s) => s.id !== id);
		});
	}
	decision(input: Pick<Decision, 'ip' | 'category' | 'duration'>) {
		if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(input.ip) || !validAddress(input.ip))
			throw new Error('Enter a valid IPv4 address.');
		if (this.state.decisions.some((d) => d.ip === input.ip))
			throw new Error('A decision already exists for this IP.');
		this.commit((state) => {
			state.decisions.unshift({
				...input,
				id: this.id('dec'),
				created: new Date().toISOString(),
			});
			this.event(
				state,
				'Security',
				input.ip,
				'Blocking decision simulated. No network traffic was blocked.',
			);
		});
	}
	removeDecision(id: string) {
		this.commit((state) => {
			state.decisions = state.decisions.filter((d) => d.id !== id);
		});
	}
	saveAccount(input: Omit<Account, 'id'>, id?: string) {
		if (
			!input.name.trim() ||
			(!input.databaseId && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email))
		)
			throw new Error('Enter a name and valid email.');
		this.commit((state) => {
			const item = state.accounts.find((a) => a.id === id);
			if (item) Object.assign(item, input);
			else state.accounts.push({ ...input, id: this.id('user') });
		});
	}
	removeAccount(id: string) {
		this.commit((state) => {
			state.accounts = state.accounts.filter((a) => a.id !== id);
		});
	}
	addToken(label: string, scope: string) {
		if (!label.trim()) throw new Error('Enter a label.');
		this.commit((state) => {
			state.tokens.push({
				id: this.id('token'),
				label,
				scope,
				value: 'demo_placeholder_not_a_token',
			});
		});
	}
	removeToken(id: string) {
		this.commit((state) => {
			state.tokens = state.tokens.filter((t) => t.id !== id);
		});
	}
	markRead(id?: string) {
		this.commit((state) => {
			for (const note of state.notifications) if (!id || note.id === id) note.read = true;
		});
	}
	deleteNotice(id: string) {
		this.commit((state) => {
			state.notifications = state.notifications.filter((n) => n.id !== id);
		});
	}
	saveSettings(input: Partial<MockState['settings']>) {
		if (input.appName !== undefined && !input.appName.trim())
			throw new Error('Application name is required.');
		if (input.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email))
			throw new Error('Enter a valid email address.');
		this.commit((state) => {
			Object.assign(state.settings, input);
			this.event(
				state,
				'Settings updated',
				'Workspace',
				'Preferences saved for this demo session.',
			);
		});
	}
	async service(serverId: string, name: string) {
		await delay();
		this.commit((state) => {
			const services = state.services[serverId];
			if (services) services[name] = !services[name];
			this.event(
				state,
				'Service updated',
				name,
				'Service state changed in the prototype only.',
			);
		});
	}
}
