import { expect, it } from 'vitest';
import { localSetupMutation, sameOriginMutation } from './request-policy';

it('rejects cross-site, absent-origin and same-site sibling mutations', () => {
	const url = 'https://console.example';
	expect(
		sameOriginMutation(new Headers({ origin: url, 'sec-fetch-site': 'same-origin' }), url),
	).toBe(true);
	expect(
		sameOriginMutation(
			new Headers({ origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' }),
			url,
		),
	).toBe(false);
	expect(
		sameOriginMutation(new Headers({ origin: url, 'sec-fetch-site': 'same-site' }), url),
	).toBe(false);
	expect(sameOriginMutation(new Headers(), url)).toBe(false);
	expect(sameOriginMutation(new Headers({ origin: url }), url)).toBe(true);
});

it('accepts local setup with a canonical Origin or same-origin Referer', () => {
	const url = 'http://127.0.0.1:3000/';
	expect(localSetupMutation(new Headers({ origin: 'http://127.0.0.1:3000' }), url)).toBe(true);
	for (const site of [undefined, 'same-origin']) {
		const headers = new Headers({ referer: `${url}setup` });
		if (site) headers.set('sec-fetch-site', site);
		expect(localSetupMutation(headers, url)).toBe(true);
	}
});
it('rejects untrusted, missing and malformed setup addresses', () => {
	const url = 'http://127.0.0.1:3000';
	const cases: Record<string, string>[] = [
		{},
		{ referer: 'http://attacker.example/setup' },
		{ referer: 'http://127.0.0.1:3001/setup' },
		{ referer: 'http://localhost:3000/setup' },
		{ referer: 'invalid' },
		{ origin: 'null', referer: `${url}/setup` },
		{ origin: 'http://attacker.example', referer: `${url}/setup` },
		{ 'sec-fetch-site': 'cross-site', referer: `${url}/setup` },
		{ 'sec-fetch-site': 'same-site', referer: `${url}/setup` },
	];
	for (const headers of cases) expect(localSetupMutation(new Headers(headers), url)).toBe(false);
	for (const canonical of ['', 'invalid', 'http://attacker.example', 'https://127.0.0.1:3000'])
		expect(localSetupMutation(new Headers({ origin: canonical }), canonical)).toBe(false);
});
