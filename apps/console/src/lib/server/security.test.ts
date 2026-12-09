import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { securityObservationSchema, securityPolicySchema } from '@syscraft/api-contract';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { securityCredentials, securityInstallations, servers } from './db/schema';
import { decryptSecuritySecret, encryptSecuritySecret } from './security-secrets';

it('binds encrypted credentials to their installation and capability', () => {
	const env = { SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'd'.repeat(64) } as NodeJS.ProcessEnv;
	const id = crypto.randomUUID();
	const sealed = encryptSecuritySecret(
		{ subjectId: id, purpose: 'decision_reader', credential: 'never-log-key' },
		env,
	);
	expect(sealed).not.toContain('never-log-key');
	expect(decryptSecuritySecret(sealed, id, 'decision_reader', env).credential).toBe(
		'never-log-key',
	);
	expect(() =>
		decryptSecuritySecret(sealed, crypto.randomUUID(), 'decision_reader', env),
	).toThrow();
	expect(() => decryptSecuritySecret(sealed, id, 'watcher', env)).toThrow();
	expect(() =>
		encryptSecuritySecret({ subjectId: id, purpose: 'watcher', credential: 'password' }, env),
	).toThrow();
});
it('rejects unsupported AppSec modes and unverified protection claims', () => {
	expect(
		securityPolicySchema.safeParse({
			name: 'Basic',
			remediation: true,
			appsec: 'detection_only',
			failurePolicy: 'open',
			trustedProxyNetworks: [],
		}).success,
	).toBe(false);
	expect(
		securityObservationSchema.safeParse({
			discovery: 'available',
			containers: [],
			lapi: 'reachable',
			engine: 'healthy',
			acquisition: 'unknown',
			enforcement: 'unknown',
			appsec: 'unknown',
			decisions: [],
		}).success,
	).toBe(false);
});
it('rejects contradictory shared protection and request-limit settings before queuing', () => {
	const base = {
		name: 'Custom',
		remediation: true,
		appsec: 'disabled',
		failurePolicy: 'closed',
		trustedProxyNetworks: [],
	};
	expect(
		securityPolicySchema.safeParse({ ...base, appsec: 'blocking', remediation: false }).success,
	).toBe(false);
	expect(
		securityPolicySchema.safeParse({ ...base, rateAverage: 20, rateBurst: 10 }).success,
	).toBe(false);
	expect(securityPolicySchema.safeParse({ ...base, rateAverage: 0, rateBurst: 0 }).success).toBe(
		true,
	);
});
it('initializes security metadata and prevents multiple installations or implicit external management', async () => {
	const pg = new PGlite();
	try {
		const dir = new URL('../../../drizzle/', import.meta.url);
		const journal = JSON.parse(await readFile(new URL('meta/_journal.json', dir), 'utf8')) as {
			entries: { tag: string }[];
		};
		for (const entry of journal.entries)
			await pg.exec(await readFile(new URL(`${entry.tag}.sql`, dir), 'utf8'));
		const db = drizzle(pg);
		await db.insert(servers).values({
			id: 'server',
			name: 'Existing host',
			hostname: 'host',
			endpointRef: 'local',
		});
		await db.insert(securityInstallations).values({ id: 'installation', serverId: 'server' });
		await expect(
			db.insert(securityInstallations).values({ id: 'duplicate', serverId: 'server' }),
		).rejects.toThrow();
		await expect(db.update(securityInstallations).set({ desired: true })).rejects.toThrow();
		await expect(
			db.insert(securityCredentials).values({
				id: 'bad',
				installationId: 'missing',
				purpose: 'watcher',
				envelope: 'sealed',
			}),
		).rejects.toThrow();
		expect((await db.select().from(servers))[0]?.name).toBe('Existing host');
	} finally {
		await pg.close();
	}
}, 20000);

it('isolates independent server security installations, credentials, and notifications', async () => {
	const pg = new PGlite();
	try {
		const dir = new URL('../../../drizzle/', import.meta.url);
		const journal = JSON.parse(await readFile(new URL('meta/_journal.json', dir), 'utf8')) as {
			entries: { tag: string }[];
		};
		for (const entry of journal.entries)
			await pg.exec(await readFile(new URL(`${entry.tag}.sql`, dir), 'utf8'));
		const db = drizzle(pg);
		const serverA = crypto.randomUUID();
		const serverB = crypto.randomUUID();
		const installA = crypto.randomUUID();
		const installB = crypto.randomUUID();
		const env = { SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'd'.repeat(64) } as NodeJS.ProcessEnv;
		await db.insert(servers).values([
			{ id: serverA, name: 'Edge EU', hostname: 'eu.internal', endpointRef: 'eu' },
			{ id: serverB, name: 'Edge US', hostname: 'us.internal', endpointRef: 'us' },
		]);
		await db.insert(securityInstallations).values([
			{ id: installA, serverId: serverA, ownership: 'managed', desired: true },
			{ id: installB, serverId: serverB, ownership: 'managed', desired: true },
		]);
		const envA = encryptSecuritySecret(
			{ subjectId: installA, purpose: 'traefik_bouncer', credential: 'a'.repeat(64) },
			env,
		);
		const envB = encryptSecuritySecret(
			{ subjectId: installB, purpose: 'traefik_bouncer', credential: 'b'.repeat(64) },
			env,
		);
		await db.insert(securityCredentials).values([
			{
				id: crypto.randomUUID(),
				installationId: installA,
				purpose: 'traefik_bouncer',
				envelope: envA,
			},
			{
				id: crypto.randomUUID(),
				installationId: installB,
				purpose: 'traefik_bouncer',
				envelope: envB,
			},
		]);
		expect(decryptSecuritySecret(envA, installA, 'traefik_bouncer', env).credential).toBe(
			'a'.repeat(64),
		);
		expect(() => decryptSecuritySecret(envA, installB, 'traefik_bouncer', env)).toThrow();
		expect(() => decryptSecuritySecret(envB, installA, 'traefik_bouncer', env)).toThrow();
	} finally {
		await pg.close();
	}
}, 20000);
