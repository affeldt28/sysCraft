import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockService } from './service';

async function finish<T>(promise: Promise<T>) {
	await vi.runAllTimersAsync();
	return promise;
}
describe('central PHP management', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	it('installs per server, exposes progress, and makes the first version default', async () => {
		const service = new MockService();
		const task = service.installPhp('srv-3', '8.3');
		expect(service.getSnapshot().php.find((p) => p.serverId === 'srv-3')?.status).toBe(
			'Installing',
		);
		expect(service.phpVersions('srv-3')).toEqual([]);
		await finish(task);
		expect(service.defaultPhp('srv-3')).toBe('8.3');
		expect(service.phpVersions('srv-1').map((p) => p.version)).not.toContain('8.2');
	});
	it('changes defaults without changing existing websites and protects defaults/in-use versions', async () => {
		const service = new MockService();
		await expect(service.removePhp('php-1')).rejects.toThrow('websites');
		service.setDefaultPhp('php-2');
		expect(service.defaultPhp('srv-1')).toBe('8.3');
		expect(service.get('web-1')?.config.php).toBe('8.4');
		await expect(service.removePhp('php-2')).rejects.toThrow('default');
	});
	it('removes unused versions and rejects unavailable versions in website mutations', async () => {
		const service = new MockService();
		await finish(service.removePhp('php-2'));
		const site = service.get('web-1')!;
		await expect(
			service.update(site.id, {
				name: site.name,
				serverId: site.serverId,
				config: { ...site.config, php: '8.3' },
			}),
		).rejects.toThrow('installed');
		expect(service.phpVersions('srv-1').map((p) => p.version)).toEqual(['8.4']);
	});
	it('migrates PHP websites and their container image before allowing removal', async () => {
		const service = new MockService();
		service.setDefaultPhp('php-2');
		for (const site of service.phpWebsites('srv-1', '8.4'))
			await finish(
				service.update(site.id, {
					name: site.name,
					serverId: site.serverId,
					config: { ...site.config, php: '8.3' },
				}),
			);
		expect(service.get('ctr-1')?.config.image).toBe('wordpress:php8.3-fpm');
		await finish(service.removePhp('php-1'));
		expect(service.phpVersions('srv-1').map((p) => p.version)).toEqual(['8.3']);
	});
	it('rejects duplicates, missing servers and unknown catalog entries', async () => {
		const service = new MockService();
		await expect(service.installPhp('srv-1', '8.4')).rejects.toThrow('already installed');
		await expect(service.installPhp('missing', '8.4')).rejects.toThrow('existing server');
		await expect(service.installPhp('srv-1', '0.0')).rejects.toThrow('available');
	});
});
