import { websiteHostnameSchema } from '@syscraft/api-contract';
import { expect, it, vi } from 'vitest';
import { inspectDns } from './domain-dns';

vi.mock('@tanstack/react-start/server-only', () => ({}));
const queries = vi.hoisted(() => ({
	resolve4: vi.fn(),
	resolve6: vi.fn(),
	resolveCname: vi.fn(),
	options: vi.fn(),
}));
vi.mock('node:dns/promises', () => ({
	Resolver: class {
		constructor(options: object) {
			queries.options(options);
		}
		resolve4 = queries.resolve4;
		resolve6 = queries.resolve6;
		resolveCname = queries.resolveCname;
	},
}));

it('compares DNS answers with a configured IPv6 endpoint and reports per-record failures', async () => {
	queries.resolve4.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ETIMEOUT' }));
	queries.resolve6.mockResolvedValueOnce(['2001:db8::1']);
	queries.resolveCname.mockResolvedValueOnce(['target.example']);
	const result = await inspectDns('site.example', '2001:0db8:0:0:0:0:0:1');
	expect(queries.options).toHaveBeenCalledWith({ timeout: 2000, tries: 1 });
	expect(result.observed).toEqual({
		a: { records: [], status: 'timeout' },
		aaaa: { records: ['2001:db8::1'], status: 'resolved' },
		cname: { records: ['target.example'], status: 'resolved' },
	});
	expect(result.matchedAddresses).toEqual(['2001:db8::1']);
});

it('resolves a configured DNS endpoint and distinguishes an absent record from an absent name', async () => {
	queries.resolve4.mockResolvedValueOnce(['192.0.2.1']).mockResolvedValueOnce(['192.0.2.2']);
	queries.resolve6
		.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENODATA' }))
		.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOTFOUND' }));
	queries.resolveCname.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENODATA' }));
	const result = await inspectDns('site.example', 'server.example');
	expect(result.expected.addresses).toEqual(['192.0.2.2']);
	expect(result.expected.aaaa?.status).toBe('not_found');
	expect(result.observed.aaaa.status).toBe('no_data');
	expect(result.matchedAddresses).toEqual([]);
});

it('normalizes internationalized domains and rejects URL components and route syntax', () => {
	for (const hostname of ['BÜCHER.Example.', 'xn--bcher-kva.example'])
		expect(websiteHostnameSchema.parse(hostname)).toBe('xn--bcher-kva.example');
	for (const input of [
		'https://site.example',
		'user@site.example',
		'site.example:443',
		'*.example',
		'site%2eexample',
		'site.example/path',
	])
		expect(websiteHostnameSchema.safeParse(input).success).toBe(false);
});
