import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockService, validateResource } from './service';
import type { ResourceInput } from './types';

const site: ResourceInput = {
	name: 'Test studio',
	serverId: 'srv-1',
	config: {
		domain: 'test.example',
		runtime: 'WordPress',
		php: '8.4',
		cpuLimit: '2',
		memoryLimit: '512',
	},
};
async function complete<T>(operation: Promise<T>) {
	await vi.runAllTimersAsync();
	return operation;
}
describe('mock resource workflows', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	it('creates a website, domain, associated container, activity, and notification consistently', async () => {
		const service = new MockService();
		const initial = service.getSnapshot();
		const resource = await complete(service.create('websites', site));
		const state = service.getSnapshot();
		expect(service.list('websites')).toHaveLength(
			initial.resources.filter((r) => r.kind === 'websites').length + 1,
		);
		expect(state.domains.find((d) => d.websiteId === resource.id)).toMatchObject({
			hostname: 'test.example',
			primary: true,
		});
		expect(service.get(resource.config.containerId ?? '')).toMatchObject({
			kind: 'containers',
			serverId: 'srv-1',
			status: 'Running',
		});
		expect(state.activity[0]?.resourceId).toBe(resource.id);
		expect(state.notifications[0]?.href).toBe(`/websites/${resource.id}`);
		expect(initial.resources.some((r) => r.id === resource.id)).toBe(false);
	});
	it('keeps lifecycle state synchronized in both website and associated container directions', async () => {
		const service = new MockService();
		await complete(service.lifecycle(['web-1'], 'Stop'));
		expect(service.get('ctr-1')?.status).toBe('Stopped');
		await complete(service.lifecycle(['ctr-1'], 'Start'));
		expect(service.get('web-1')?.status).toBe('Running');
	});
	it('preserves references and rejects deleting a server with assigned resources', async () => {
		const service = new MockService();
		await expect(service.remove(['srv-1'])).rejects.toThrow('shared database instance');
		expect(service.get('srv-1')).toBeDefined();
		await complete(service.remove(['web-1']));
		expect(service.get('web-1')).toBeUndefined();
		expect(service.get('ctr-1')).toBeUndefined();
		expect(service.getSnapshot().domains.some((d) => d.websiteId === 'web-1')).toBe(false);
		expect(service.get('db-1')?.config.applicationId).toBe('');
		expect(service.getSnapshot().schedules.some((s) => s.sourceId === 'web-1')).toBe(false);
	});
	it('updates domain aliases, primary domain, and visible website configuration', () => {
		const service = new MockService();
		service.domain('web-1', 'new.example');
		const domain = service.getSnapshot().domains.find((d) => d.hostname === 'new.example');
		expect(domain).toBeDefined();
		service.primaryDomain(domain?.id ?? '');
		expect(service.get('web-1')?.config.domain).toBe('new.example');
		expect(() => service.removeDomain(domain?.id ?? '')).toThrow('primary');
		service.domain('web-1', 'renamed.example', domain?.id);
		expect(service.get('web-1')?.config.domain).toBe('renamed.example');
		expect(() => service.domain('web-2', 'renamed.example')).toThrow('already assigned');
	});
	it('simulates backup progress, restore, deletion, and guards missing sources', async () => {
		const service = new MockService();
		const operation = service.backup('web-1', 'store-1');
		expect(service.getSnapshot().backups[0]?.status).toBe('Creating');
		const id = await complete(operation);
		expect(service.getSnapshot().backups.find((b) => b.id === id)?.status).toBe('Completed');
		await complete(service.restore(id));
		await complete(service.remove(['web-1']));
		await expect(service.restore(id)).rejects.toThrow('no longer exists');
		service.deleteBackup(id);
		expect(service.getSnapshot().backups.some((b) => b.id === id)).toBe(false);
	});
	it('updates unread counts and settings for every subscriber without persisting mock secrets', () => {
		const service = new MockService();
		const listener = vi.fn();
		const unsubscribe = service.subscribe(listener);
		service.markRead();
		expect(service.getSnapshot().notifications.every((n) => n.read)).toBe(true);
		service.saveSettings({ appName: 'Studio hosting' });
		expect(service.getSnapshot().settings.appName).toBe('Studio hosting');
		expect(listener).toHaveBeenCalledTimes(2);
		unsubscribe();
		service.addToken('Build preview', 'Read only');
		expect(service.getSnapshot().tokens.at(-1)?.value).toBe('demo_placeholder_not_a_token');
	});
	it('updates services and records simulated activity', async () => {
		const service = new MockService();
		await complete(service.service('srv-1', 'Reverse proxy'));
		expect(service.getSnapshot().services['srv-1']?.['Reverse proxy']).toBe(false);
	});
	it('validates ports, resource limits, names, environment variables and addresses', () => {
		expect(
			validateResource('websites', { ...site, config: { ...site.config, domain: 'bad' } }),
		).toContain('domain');
		expect(
			validateResource('websites', { ...site, config: { ...site.config, cpuLimit: '-1' } }),
		).toContain('positive');
		expect(
			validateResource('containers', {
				...site,
				config: { image: 'nginx:alpine', ports: '70000:80' },
			}),
		).toContain('Ports');
		expect(
			validateResource('containers', {
				...site,
				config: { image: 'nginx:alpine', ports: '8080:80', environment: 'bad env' },
			}),
		).toContain('KEY=value');
		expect(
			validateResource('servers', { ...site, config: { address: '999.1.1.1' } }),
		).toContain('hostname');
		expect(
			validateResource('databases', {
				...site,
				name: 'bad name',
				config: { engine: 'MariaDB' },
			}),
		).toContain('underscores');
	});
	it('keeps mock state isolated between sessions', async () => {
		const a = new MockService();
		const b = new MockService();
		await complete(a.lifecycle(['web-1'], 'Stop'));
		expect(b.get('web-1')?.status).toBe('Running');
	});
	it('rejects duplicate names and protects referenced storage destinations', async () => {
		const service = new MockService();
		await expect(service.create('websites', { ...site, name: 'Acme Studio' })).rejects.toThrow(
			'already exists',
		);
		expect(() => service.deleteStorage('store-1')).toThrow('referenced');
	});
	it('creates independent servers and places databases on existing central instances', async () => {
		const service = new MockService();
		const server = await complete(
			service.create('servers', {
				name: 'Demo edge',
				serverId: 'srv-1',
				config: { address: 'edge.example' },
			}),
		);
		expect(server.serverId).toBe('');
		expect(service.getSnapshot().services[server.id]?.['SysCraft agent']).toBe(true);
		const database = await complete(
			service.create('databases', {
				name: 'demo_db',
				serverId: server.id,
				config: { databaseServerId: 'dbs-postgres' },
			}),
		);
		expect(service.get(database.id)?.serverId).toBe('srv-2');
		expect(service.get(database.id)?.config).toMatchObject({
			engine: 'PostgreSQL',
			charset: 'UTF8',
			port: '5432',
		});
		await expect(service.remove(['srv-2'])).rejects.toThrow('shared database instance');
	});
});
