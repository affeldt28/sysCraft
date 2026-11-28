import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockService } from './service';

async function finish<T>(promise: Promise<T>) {
	await vi.runAllTimersAsync();
	return promise;
}
describe('logical databases on central servers', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	it('inherits the existing instance connection and never creates or removes a container', async () => {
		const service = new MockService();
		const containers = structuredClone(service.list('containers'));
		const hosts = structuredClone(service.getSnapshot().databaseServers);
		const database = await finish(
			service.create('databases', {
				name: 'shared_app',
				serverId: 'srv-1',
				config: {
					databaseServerId: 'dbs-postgres',
					engine: 'MariaDB',
					containerId: 'ctr-1',
				},
			}),
		);
		expect(database.serverId).toBe('srv-2');
		expect(database.config).toMatchObject({
			databaseServerId: 'dbs-postgres',
			engine: 'PostgreSQL',
			version: '17',
			port: '5432',
			hostname: 'postgres.internal.example',
		});
		expect(database.config.containerId).toBeUndefined();
		expect(service.list('containers')).toEqual(containers);
		await finish(service.remove([database.id]));
		expect(service.list('containers')).toEqual(containers);
		expect(service.getSnapshot().databaseServers).toEqual(hosts);
	});
	it('requires an existing central instance and prevents unsupported migrations or process lifecycle', async () => {
		const service = new MockService();
		await expect(
			service.create('databases', {
				name: 'missing',
				serverId: 'srv-1',
				config: { databaseServerId: 'missing' },
			}),
		).rejects.toThrow('central database server');
		const database = service.get('db-1')!;
		await expect(
			service.update(database.id, {
				name: database.name,
				serverId: database.serverId,
				config: { ...database.config, databaseServerId: 'dbs-postgres' },
			}),
		).rejects.toThrow('migration');
		await expect(service.lifecycle([database.id], 'Stop')).rejects.toThrow(
			'central database server',
		);
	});
	it('scopes database names to their central instance', async () => {
		const service = new MockService();
		await finish(
			service.create('databases', {
				name: 'shared_name',
				serverId: 'srv-1',
				config: { databaseServerId: 'dbs-maria' },
			}),
		);
		await finish(
			service.create('databases', {
				name: 'shared_name',
				serverId: 'srv-2',
				config: { databaseServerId: 'dbs-postgres' },
			}),
		);
		await expect(
			service.create('databases', {
				name: 'shared_name',
				serverId: 'srv-1',
				config: { databaseServerId: 'dbs-maria' },
			}),
		).rejects.toThrow('already exists');
	});
});
