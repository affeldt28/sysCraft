import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import { managedSecurityObservationSchema } from '@syscraft/api-contract';
import { count, desc, eq, ne, sql } from 'drizzle-orm';
import { database } from './db';
import { securityEvents, servers } from './db/schema';

// Sanitized native alert projections only; no request bodies, headers or raw context.
export async function recordSecurityAlerts(serverId: string, input: unknown, now = new Date()) {
	const observation = managedSecurityObservationSchema.parse(input);
	const cutoff = new Date(now.getTime() - 30 * 86400000);
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824, hashtext(${serverId}))`);
		const rows = observation.alerts.flatMap((alert) => {
			const occurredAt = new Date(alert.created_at);
			if (!Number.isFinite(occurredAt.getTime()) || occurredAt < cutoff || occurredAt > now)
				return [];
			return [
				{
					id: createHash('sha256')
						.update(
							JSON.stringify([
								serverId,
								alert.id,
								alert.created_at,
								alert.scenario,
								alert.source,
							]),
						)
						.digest('hex'),
					serverId,
					nativeId: String(alert.id),
					kind:
						alert.scenario.startsWith('syscraft:') ||
						alert.decisions.some((decision) => decision.origin === 'cscli')
							? 'manual_decision'
							: alert.scenario.includes('appsec') ||
									alert.scenario.startsWith('crowdsecurity/vpatch-') ||
									alert.scenario === 'crowdsecurity/http-generic-test'
								? 'appsec_detection'
								: 'detection',
					scenario: alert.scenario,
					source: alert.source,
					decisionCount: alert.decisions.length,
					occurredAt,
					capturedAt: now,
				},
			];
		});
		if (rows.length) await tx.insert(securityEvents).values(rows).onConflictDoNothing();
		await tx.execute(
			sql`DELETE FROM ${securityEvents} WHERE ${securityEvents.serverId} = ${serverId} AND (${securityEvents.occurredAt} < ${cutoff} OR ${securityEvents.id} IN (SELECT id FROM security_events WHERE server_id = ${serverId} ORDER BY occurred_at DESC, id DESC OFFSET 10000))`,
		);
	});
}
export async function pruneSecurityHistory(now = new Date()) {
	const cutoff = new Date(now.getTime() - 30 * 86400000);
	await database().db.delete(securityEvents).where(sql`${securityEvents.occurredAt} < ${cutoff}`);
}
export async function securityHistory() {
	await pruneSecurityHistory();
	const cutoff = new Date(Date.now() - 30 * 86400000);
	return database()
		.db.select({
			id: securityEvents.id,
			serverId: securityEvents.serverId,
			server: servers.name,
			kind: securityEvents.kind,
			scenario: securityEvents.scenario,
			source: securityEvents.source,
			decisionCount: securityEvents.decisionCount,
			occurredAt: securityEvents.occurredAt,
		})
		.from(securityEvents)
		.innerJoin(servers, eq(servers.id, securityEvents.serverId))
		.where(sql`${securityEvents.occurredAt} >= ${cutoff}`)
		.orderBy(desc(securityEvents.occurredAt))
		.limit(500);
}

export async function securityAnalytics() {
	await pruneSecurityHistory();
	const db = database().db;
	const day = sql<string>`to_char(${securityEvents.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
	const daily = await db
		.select({ id: day, detections: count() })
		.from(securityEvents)
		.where(ne(securityEvents.kind, 'manual_decision'))
		.groupBy(day)
		.orderBy(desc(day))
		.limit(30);
	const scenarios = await db
		.select({ id: securityEvents.scenario, detections: count() })
		.from(securityEvents)
		.where(ne(securityEvents.kind, 'manual_decision'))
		.groupBy(securityEvents.scenario)
		.orderBy(desc(count()))
		.limit(20);
	return { daily, scenarios };
}
