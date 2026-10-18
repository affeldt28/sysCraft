import { expect, it } from 'vitest';
import { sameOriginMutation } from './request-policy';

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
