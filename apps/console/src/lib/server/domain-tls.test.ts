import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));
const connect = vi.hoisted(() => vi.fn());
vi.mock('node:tls', () => ({ connect }));

import { inspectServedTls, publicTlsAddress } from './domain-tls';

it('limits checks to public addresses and pins the trusted handshake to the expected address', async () => {
	for (const address of [
		'127.0.0.1',
		'169.254.169.254',
		'168.63.129.16',
		'10.0.0.1',
		'::1',
		'::ffff:192.168.0.1',
		'fc00::1',
		'2001:db8::1',
	])
		expect(publicTlsAddress(address)).toBe(false);
	expect(publicTlsAddress('2606:4700::1')).toBe(true);
	const expiry = new Date(Date.now() + 86_400_000).toISOString();
	const socket = Object.assign(new EventEmitter(), {
		authorized: true,
		destroy: vi.fn(),
		getPeerCertificate: () => ({ valid_to: expiry }),
	});
	connect.mockReturnValueOnce(socket);
	const pending = inspectServedTls('tls.example.org', ['10.0.0.1', '1.1.1.1', '1.1.1.1']);
	socket.emit('secureConnect');
	expect(connect).toHaveBeenCalledExactlyOnceWith({
		host: '1.1.1.1',
		port: 443,
		servername: 'tls.example.org',
		rejectUnauthorized: true,
	});
	expect((await pending).endpoints).toEqual([
		{ address: '1.1.1.1', status: 'expiring', expiresAt: expiry },
	]);
	expect(socket.destroy).toHaveBeenCalledOnce();
});
