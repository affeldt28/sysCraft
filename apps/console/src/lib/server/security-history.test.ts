import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { count, eq, sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { closeDatabase, database, initializeDatabase } from './db';
import { securityEvents, servers } from './db/schema';
import { recordSecurityAlerts, securityAnalytics } from './security-history';

it('deduplicates native detections across polls, isolates servers and caps historical retention', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-security-history-'));
	const previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	try {
		await initializeDatabase();
		const db = database().db;
		const [first] = await db.select().from(servers);
		const second = crypto.randomUUID();
		await db
			.insert(servers)
			.values({ id: second, name: 'Second', hostname: 'second.test', endpointRef: 'second' });
		const now = new Date();
		const observation = {
			version: '1.8.1',
			lapi: true,
			manual_decisions: [],
			alerts: [
				{
					id: 1,
					scenario: 'crowdsecurity/appsec-generic-test',
					source: '2001:db8::1',
					created_at: now.toISOString(),
					decisions: [],
				},
			],
		};
		await recordSecurityAlerts(first!.id, observation, now);
		await recordSecurityAlerts(first!.id, observation, now);
		await recordSecurityAlerts(second, observation, now);
		expect(await db.select().from(securityEvents)).toHaveLength(2);
		const analytics = await securityAnalytics();
		expect(analytics.daily[0]?.detections).toBe(2);
		expect(analytics.scenarios).toEqual([
			{ id: 'crowdsecurity/appsec-generic-test', detections: 2 },
		]);
		await recordSecurityAlerts(
			first!.id,
			{
				...observation,
				alerts: [
					{
						...observation.alerts[0]!,
						id: 2,
						scenario: 'syscraft:fixture-operation:manual test',
					},
				],
			},
			now,
		);
		expect(
			await db
				.select()
				.from(securityEvents)
				.where(eq(securityEvents.kind, 'manual_decision')),
		).toHaveLength(1);
		expect((await securityAnalytics()).daily[0]?.detections).toBe(2);

		expect((await db.select().from(securityEvents))[0]?.kind).toBe('appsec_detection');
		await db.execute(
			sql`INSERT INTO security_events (id, server_id, native_id, kind, scenario, source, decision_count, occurred_at) SELECT 'fixture-' || n, ${first!.id}, n, 'detection', 'fixture', '192.0.2.1', 0, ${now}::timestamptz FROM generate_series(1,10005) AS n`,
		);
		await recordSecurityAlerts(first!.id, observation, now);
		expect(
			(
				await db
					.select({ total: count() })
					.from(securityEvents)
					.where(eq(securityEvents.serverId, first!.id))
			)[0]?.total,
		).toBe(10000);
		expect(
			await db.select().from(securityEvents).where(eq(securityEvents.serverId, second)),
		).toHaveLength(1);
		await recordSecurityAlerts(first!.id, observation, new Date(now.getTime() + 31 * 86400000));
		expect(
			await db.select().from(securityEvents).where(eq(securityEvents.serverId, first!.id)),
		).toHaveLength(0);
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
