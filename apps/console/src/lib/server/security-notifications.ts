import '@tanstack/react-start/server-only';
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import { settings } from './db/schema';

const issueSchema = z.enum([
	'synchronization',
	'agent_authentication',
	'middleware',
	'configuration',
	'acquisition',
	'appsec',
	'route',
]);
const noticeSchema = z
	.object({
		id: z.string().max(200),
		serverId: z.uuid(),
		server: z.string().max(200),
		issue: issueSchema,
		severity: z.enum(['warning', 'critical']).default('warning'),
		title: z.string().max(200),
		message: z.string().max(500),
		active: z.boolean(),
		read: z.boolean(),
		firstSeen: z.string().datetime(),
		lastSeen: z.string().datetime(),
		lastNotified: z.string().datetime(),
		occurrences: z.number().int().min(1).max(1000000),
	})
	.strict();
export type SecurityNotice = z.infer<typeof noticeSchema>;
const descriptions = {
	agent_authentication: [
		'Agent authentication rejected',
		'The enrolled agent rejected its credential. Review operator credential rotation and the enrolled identity before retrying.',
	],
	synchronization: [
		'Security synchronization unavailable',
		'The managed security service could not be observed. Check the agent and CrowdSec before relying on dashboard status.',
	],
	middleware: [
		'Security middleware unavailable',
		'Traefik has not loaded the expected CrowdSec middleware. Review managed routing and operation history.',
	],
	configuration: [
		'Security configuration changed',
		'The managed middleware file differs from the agent’s saved policy. Review the change before recovery.',
	],
	appsec: [
		'AppSec inspection unavailable',
		'The expected AppSec acquisition configuration or local inspection listener is unavailable. Review the managed engine and its failure policy; listening alone does not verify request inspection.',
	],
	acquisition: [
		'Security acquisition unavailable',
		'The expected Traefik acquisition file is missing, unreadable or changed. Log processing is not verified.',
	],
	route: [
		'Website security assignment changed',
		'At least one managed website route differs from its security assignment. Review affected website policies.',
	],
} as const;
export function nextSecurityNotice(
	previous: SecurityNotice | null,
	serverId: string,
	server: string,
	issue: z.infer<typeof issueSchema>,
	active: boolean | undefined,
	now = new Date(),
): SecurityNotice | null {
	if (active === undefined) return previous;
	if (!active && !previous) return null;
	const repeat =
		active &&
		(!previous?.active ||
			now.getTime() - new Date(previous.lastNotified).getTime() >= 30 * 60000);
	const [title, message] = descriptions[issue];
	return {
		id: `security-notice:${serverId}:${issue}`,
		serverId,
		server,
		issue,
		severity: ['configuration', 'route', 'agent_authentication'].includes(issue)
			? 'critical'
			: 'warning',
		title,
		message,
		active,
		read: repeat ? false : (previous?.read ?? false),
		firstSeen: previous?.firstSeen ?? now.toISOString(),
		lastSeen: now.toISOString(),
		lastNotified: repeat ? now.toISOString() : previous!.lastNotified,
		occurrences: Math.min(1000000, (previous?.occurrences ?? 0) + (active ? 1 : 0)),
	};
}
export async function synchronizeSecurityNotices(
	serverId: string,
	server: string,
	issues: z.infer<typeof issueSchema>[],
	unobserved: z.infer<typeof issueSchema>[] = [],
) {
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711825, hashtext(${serverId}))`);
		for (const issue of issueSchema.options) {
			const key = `security-notice:${serverId}:${issue}`;
			const [row] = await tx.select().from(settings).where(eq(settings.key, key));
			const parsed = noticeSchema.safeParse(row?.value);
			const next = nextSecurityNotice(
				parsed.success ? parsed.data : null,
				serverId,
				server,
				issue,
				unobserved.includes(issue) ? undefined : issues.includes(issue),
			);
			if (next)
				await tx
					.insert(settings)
					.values({ key, value: next })
					.onConflictDoUpdate({
						target: settings.key,
						set: { value: next, updatedAt: new Date() },
					});
		}
	});
}
export async function securityNotifications() {
	const rows = await database()
		.db.select()
		.from(settings)
		.where(like(settings.key, 'security-notice:%'))
		.orderBy(desc(settings.updatedAt))
		.limit(200);
	return rows.flatMap((row) => {
		const parsed = noticeSchema.safeParse(row.value);
		return parsed.success ? [parsed.data] : [];
	});
}
export async function readSecurityNotifications(id?: string) {
	await database().db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(settings)
			.where(
				and(like(settings.key, 'security-notice:%'), id ? eq(settings.key, id) : undefined),
			)
			.for('update');
		for (const row of rows) {
			const parsed = noticeSchema.safeParse(row.value);
			if (parsed.success)
				await tx
					.update(settings)
					.set({ value: { ...parsed.data, read: true } })
					.where(eq(settings.key, row.key));
		}
	});
}
