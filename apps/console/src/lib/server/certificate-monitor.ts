import '@tanstack/react-start/server-only';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { database } from './db';
import { websiteDomains, websites } from './db/schema';
import { inspectWebsiteCertificate } from './websites';

const interval = 60 * 60 * 1000;
const state = globalThis as typeof globalThis & {
	__sysCraftCertificateMonitorBusy?: boolean;
	__sysCraftCertificateMonitorAt?: number;
};

export async function checkNextCertificate(now = new Date()) {
	const db = database().db;
	const domain = await db.transaction(async (tx) => {
		const [next] = await tx
			.select({ hostname: websiteDomains.hostname, websiteId: websiteDomains.websiteId })
			.from(websiteDomains)
			.innerJoin(websites, eq(websiteDomains.websiteId, websites.id))
			.where(
				and(
					isNull(websites.deletedAt),
					sql`${websites.lastDeploymentAt} IS NOT NULL AND ${websites.desiredState} <> 'deleted'`,
					sql`${websiteDomains.hostname} !~ '\\.(localhost|local|test|invalid|example|onion|internal)$'`,
					or(
						isNull(websiteDomains.certificateCheckClaimedAt),
						lt(
							websiteDomains.certificateCheckClaimedAt,
							new Date(now.getTime() - interval),
						),
					),
				),
			)
			.orderBy(
				sql`${websiteDomains.certificateCheckClaimedAt} ASC NULLS FIRST`,
				websiteDomains.hostname,
			)
			.limit(1)
			.for('update', { skipLocked: true });
		if (!next) return;
		await tx
			.update(websiteDomains)
			.set({ certificateCheckClaimedAt: now })
			.where(
				and(
					eq(websiteDomains.websiteId, next.websiteId),
					eq(websiteDomains.hostname, next.hostname),
				),
			);
		return next;
	});
	if (!domain) return;

	// The interactive inspection also requires an observed TLS router and pins the public DNS endpoint.
	const result = await inspectWebsiteCertificate(
		domain.websiteId,
		domain.hostname,
		crypto.randomUUID(),
	).catch(() => null);
	await db
		.update(websiteDomains)
		.set({ certificateInspection: result })
		.where(
			and(
				eq(websiteDomains.websiteId, domain.websiteId),
				eq(websiteDomains.hostname, domain.hostname),
				eq(websiteDomains.certificateCheckClaimedAt, now),
			),
		);
}

export function scheduleCertificateMonitoring() {
	if (
		state.__sysCraftCertificateMonitorBusy ||
		Date.now() - (state.__sysCraftCertificateMonitorAt ?? 0) < 5000
	)
		return;
	state.__sysCraftCertificateMonitorBusy = true;
	state.__sysCraftCertificateMonitorAt = Date.now();
	void checkNextCertificate()
		.catch(() => {
			// Keep operation processing independent of certificate monitoring.
		})
		.finally(() => {
			state.__sysCraftCertificateMonitorBusy = false;
		});
}
