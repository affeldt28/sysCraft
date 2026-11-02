import '@tanstack/react-start/server-only';
import { and, eq } from 'drizzle-orm';
import { database } from './db';
import { securityInstallations } from './db/schema';

const state = globalThis as typeof globalThis & {
	__ferrixSecuritySyncAt?: number;
	__ferrixSecuritySyncBusy?: boolean;
};
// Runs alongside the existing operation worker. Enforcement never depends on this observer.
export function scheduleSecuritySync() {
	if (state.__ferrixSecuritySyncBusy || Date.now() - (state.__ferrixSecuritySyncAt ?? 0) < 60000)
		return;
	state.__ferrixSecuritySyncAt = Date.now();
	state.__ferrixSecuritySyncBusy = true;
	void (async () => {
		await (await import('./security-history')).pruneSecurityHistory();
		const managed = await database()
			.db.select({ id: securityInstallations.id })
			.from(securityInstallations)
			.where(
				and(
					eq(securityInstallations.ownership, 'managed'),
					eq(securityInstallations.desired, true),
				),
			)
			.limit(1);
		if (managed.length)
			await (await import('./security')).securityOverview(crypto.randomUUID());
	})()
		.catch(() => {
			// A transient synchronization failure must not stop operation processing or change enforcement.
		})
		.finally(() => {
			state.__ferrixSecuritySyncBusy = false;
		});
}
