import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { hashPassword } from 'better-auth/crypto';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it } from 'vitest';
import { dataMode, isAdministrator } from '../runtime';
import { authOptions } from './auth';
import * as schema from './db/schema';

it('validates explicit modes, production cookies, secrets and admin authorization', () => {
	expect(dataMode({ NODE_ENV: 'production' })).toBe('live');
	expect(dataMode({ SYSCRAFT_MODE: 'demo' })).toBe('demo');
	expect(() => dataMode({ SYSCRAFT_MODE: 'invalid' })).toThrow();
	expect(isAdministrator({ user: { role: 'member' } })).toBe(false);
	expect(isAdministrator(null)).toBe(false);
	expect(() => authOptions({})).toThrow();
	const options = authOptions({
		BETTER_AUTH_URL: 'https://syscraft.example',
		BETTER_AUTH_SECRET: 'x'.repeat(48),
		NODE_ENV: 'production',
	});
	expect(options.advanced.useSecureCookies).toBe(true);
	expect(options.advanced.cookiePrefix).toBe('syscraft');
	expect(options.appName).toBe('SysCraft');
	expect(options.trustedOrigins).toEqual(['https://syscraft.example']);
	expect(options.emailAndPassword.disableSignUp).toBe(true);
});
it('authenticates a provisioned administrator, rejects signup and invalid sessions', async () => {
	const pg = new PGlite();
	try {
		await pg.exec(
			await readFile(new URL('../../../drizzle/0000_syscraft.sql', import.meta.url), 'utf8'),
		);
		const db = drizzle(pg, { schema });
		await db.insert(schema.user).values({
			id: 'admin',
			email: 'admin@example.test',
			name: 'Administrator',
			role: 'admin',
		});
		await db.insert(schema.account).values({
			id: 'credential',
			userId: 'admin',
			providerId: 'credential',
			accountId: 'admin',
			password: await hashPassword('test-only-password-123!'),
		});
		const auth = betterAuth({
			...authOptions({
				BETTER_AUTH_URL: 'http://127.0.0.1:3000',
				BETTER_AUTH_SECRET: 'test-secret-'.repeat(5),
				SYSCRAFT_DEV_MANAGED: '1',
				SYSCRAFT_DEV_DATABASE: '/test/development',
			}),
			database: drizzleAdapter(db, { provider: 'pg', schema }),
		});
		const req = (path: string, body: unknown) =>
			new Request(`http://localhost:3000/api/auth/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
				body: JSON.stringify(body),
			});
		expect(
			(
				await auth.handler(
					req('sign-up/email', {
						email: 'new@example.test',
						name: 'New',
						password: 'test-only-password-123!',
					}),
				)
			).ok,
		).toBe(false);
		const response = await auth.handler(
			req('sign-in/email', {
				email: 'admin@example.test',
				password: 'test-only-password-123!',
			}),
		);
		expect(response.status).toBe(200);
		const cookies = response.headers
			.getSetCookie()
			.map((cookie) => cookie.split(';')[0])
			.join('; ');
		const session = await auth.api.getSession({ headers: new Headers({ cookie: cookies }) });
		expect(session?.user.id).toBe('admin');
		expect(isAdministrator(session)).toBe(true);
		expect(
			await auth.api.getSession({
				headers: new Headers({ cookie: 'syscraft.session_token=invalid' }),
			}),
		).toBeNull();
		const csrf = await auth.handler(
			new Request('http://localhost:3000/api/auth/sign-out', {
				method: 'POST',
				headers: {
					origin: 'https://untrusted.example',
					'content-type': 'application/json',
					cookie: cookies,
				},
				body: '{}',
			}),
		);
		expect(csrf.status).toBe(403);
		let limited = false;
		for (let i = 0; i < 6; i++) {
			const attempt = req('sign-in/email', {
				email: 'nobody@example.test',
				password: 'test-only-password-123!',
			});
			attempt.headers.set('x-forwarded-for', `192.0.2.${i}`);
			if ((await auth.handler(attempt)).status === 429) limited = true;
		}
		expect(limited).toBe(true);
	} finally {
		await pg.close();
	}
}, 20000);
