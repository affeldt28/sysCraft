import '@tanstack/react-start/server-only';
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { websiteHostnameSchema } from '@syscraft/api-contract';

type Lookup = {
	records: string[];
	status: 'resolved' | 'no_data' | 'not_found' | 'timeout' | 'unavailable';
};

async function lookup(request: Promise<string[]>): Promise<Lookup> {
	try {
		const records = [...new Set(await request)].sort();
		return { records, status: records.length ? 'resolved' : 'no_data' };
	} catch (error) {
		switch ((error as NodeJS.ErrnoException).code) {
			case 'ENODATA':
				return { records: [], status: 'no_data' };
			case 'ENOTFOUND':
				return { records: [], status: 'not_found' };
			case 'ETIMEOUT':
				return { records: [], status: 'timeout' };
			default:
				return { records: [], status: 'unavailable' };
		}
	}
}

function comparableAddress(value: string) {
	return isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname : value;
}

export async function inspectDns(hostname: string, endpoint: string) {
	const resolver = new Resolver({ timeout: 2000, tries: 1 });
	const name = websiteHostnameSchema.parse(hostname);
	const expectedName = websiteHostnameSchema.safeParse(endpoint);
	const expectedIp = !endpoint.includes('%') && isIP(endpoint);
	const [a, aaaa, cname, expectedA, expectedAaaa] = await Promise.all([
		lookup(resolver.resolve4(name)),
		lookup(resolver.resolve6(name)),
		lookup(resolver.resolveCname(name)),
		expectedName.success ? lookup(resolver.resolve4(expectedName.data)) : null,
		expectedName.success ? lookup(resolver.resolve6(expectedName.data)) : null,
	]);
	const observed = [...a.records, ...aaaa.records];
	const expected = expectedIp
		? [endpoint]
		: [...(expectedA?.records ?? []), ...(expectedAaaa?.records ?? [])];
	const expectedAddresses = new Set(expected.map(comparableAddress));
	const matchedAddresses = observed.filter((address) =>
		expectedAddresses.has(comparableAddress(address)),
	);
	return {
		checkedAt: new Date().toISOString(),
		observed: { a, aaaa, cname },
		expected: { endpoint, addresses: expected, a: expectedA, aaaa: expectedAaaa },
		matchedAddresses,
	};
}
