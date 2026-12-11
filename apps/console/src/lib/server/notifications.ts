import '@tanstack/react-start/server-only';
import type { PublicNotification } from '@syscraft/api-contract';
import { desc, eq } from 'drizzle-orm';
import { database } from './db';
import { notifications } from './db/schema';

type DbLike =
	| ReturnType<typeof database>['db']
	| Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

function publicNotification(row: typeof notifications.$inferSelect): PublicNotification {
	return {
		id: row.id,
		category: row.category as PublicNotification['category'],
		severity: row.severity as PublicNotification['severity'],
		resourceType: row.resourceType ?? null,
		resourceId: row.resourceId ?? null,
		title: row.title,
		message: row.message,
		read: row.read,
		createdAt: row.createdAt.toISOString(),
		readAt: row.readAt?.toISOString() ?? null,
	};
}

export async function createNotification(
	dbOrTx: DbLike,
	input: {
		category: 'maintenance' | 'deployment' | 'security' | 'system';
		severity: 'info' | 'warning' | 'critical';
		resourceType?: string | null;
		resourceId?: string | null;
		title: string;
		message: string;
	},
) {
	const [created] = await dbOrTx
		.insert(notifications)
		.values({
			id: crypto.randomUUID(),
			category: input.category,
			severity: input.severity,
			resourceType: input.resourceType ?? null,
			resourceId: input.resourceId ?? null,
			title: input.title.slice(0, 200),
			message: input.message.slice(0, 1000),
		})
		.returning();
	return publicNotification(created!);
}

export async function listNotifications(): Promise<PublicNotification[]> {
	const rows = await database()
		.db.select()
		.from(notifications)
		.orderBy(desc(notifications.createdAt))
		.limit(100);
	return rows.map(publicNotification);
}

export async function markNotificationRead(id?: string): Promise<{ updated: true }> {
	const now = new Date();
	if (id) {
		await database()
			.db.update(notifications)
			.set({ read: true, readAt: now })
			.where(eq(notifications.id, id));
	} else {
		await database()
			.db.update(notifications)
			.set({ read: true, readAt: now })
			.where(eq(notifications.read, false));
	}
	return { updated: true };
}
