import '@tanstack/react-start/server-only';
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import { settings } from './db/schema';

export const securityIssueSchema = z.enum([
	'synchronization',
	'crowdsec_unavailable',
	'lapi_unavailable',
	'enforcement_disabled',
	'policy_deployment_failed',
	'repeated_failures',
	'agent_authentication',
	'middleware',
	'configuration',
	'acquisition',
	'appsec',
	'route',
]);
export type SecurityIssue = z.infer<typeof securityIssueSchema>;
const noticeSchema = z
	.object({
		id: z.string().max(200),
		serverId: z.uuid(),
		server: z.string().max(200),
		issue: securityIssueSchema,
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
const descriptions: Record<SecurityIssue, readonly [string, string]> = {
	agent_authentication: [
		'Agent authentication rejected',
		'The enrolled agent rejected its credential. Review operator credential rotation and the enrolled identity before retrying.',
	],
	synchronization: [
		'Security synchronization unavailable',
		'The managed security service could not be observed. Check the agent and CrowdSec before relying on dashboard status.',
	],
	crowdsec_unavailable: [
		'CrowdSec engine unavailable',
		'The managed CrowdSec service could not be reached via the enrolled agent. Enforcement may be degraded according to the configured failure policy.',
	],
	lapi_unavailable: [
		'CrowdSec LAPI unavailable',
		'The managed CrowdSec local API did not respond. Decision synchronization and remediation checks cannot be verified.',
	],
	enforcement_disabled: [
		'Security enforcement disabled',
		'Managed CrowdSec remediation is currently disabled or not loaded into Traefik. Public routes are not actively enforced by CrowdSec.',
	],
	policy_deployment_failed: [
		'Security policy deployment failed',
		'A managed CrowdSec policy or key operation failed or requires manual recovery. Inspect the operation log before retrying.',
	],
	repeated_failures: [
		'Repeated security integration failures',
		'Multiple consecutive security integration or synchronization failures were observed on this server. Investigate agent, Traefik and CrowdSec health.',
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
};
export function nextSecurityNotice(
	previous: SecurityNotice | null,
	serverId: string,
	server: string,
	issue: SecurityIssue,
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
		severity: [
			'configuration',
			'route',
			'agent_authentication',
			'crowdsec_unavailable',
			'lapi_unavailable',
			'policy_deployment_failed',
			'repeated_failures',
		].includes(issue)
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
	issues: SecurityIssue[],
	unobserved: SecurityIssue[] = [],
) {
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711825, hashtext(${serverId}))`);
		let repeatedAvailabilityFailure = false;
		const coreIssues: SecurityIssue[] = [
			'synchronization',
			'crowdsec_unavailable',
			'lapi_unavailable',
		];
		for (const issue of securityIssueSchema.options) {
			if (issue === 'repeated_failures') continue;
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
			if (next) {
				if (next.active && coreIssues.includes(issue) && next.occurrences >= 3)
					repeatedAvailabilityFailure = true;
				await tx
					.insert(settings)
					.values({ key, value: next })
					.onConflictDoUpdate({
						target: settings.key,
						set: { value: next, updatedAt: new Date() },
					});
			}
		}
		const repeatedKey = `security-notice:${serverId}:repeated_failures`;
		const [existingRepeated] = await tx
			.select()
			.from(settings)
			.where(eq(settings.key, repeatedKey));
		const parsedRepeated = noticeSchema.safeParse(existingRepeated?.value);
		const repeatedActive = unobserved.includes('repeated_failures')
			? repeatedAvailabilityFailure
				? true
				: undefined
			: issues.includes('repeated_failures') || repeatedAvailabilityFailure;
		const nextRepeated = nextSecurityNotice(
			parsedRepeated.success ? parsedRepeated.data : null,
			serverId,
			server,
			'repeated_failures',
			repeatedActive,
		);
		if (nextRepeated)
			await tx
				.insert(settings)
				.values({ key: repeatedKey, value: nextRepeated })
				.onConflictDoUpdate({
					target: settings.key,
					set: { value: nextRepeated, updatedAt: new Date() },
				});
	});
}
export async function recordSecurityOperationNotice(
	tx: Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0],
	serverId: string,
	server: string,
	failed: boolean,
	repeated: boolean,
	now = new Date(),
) {
	await tx.execute(sql`SELECT pg_advisory_xact_lock(4711825, hashtext(${serverId}))`);
	const updates: Array<[SecurityIssue, boolean]> = [
		['policy_deployment_failed', failed],
		['repeated_failures', failed && repeated],
	];
	for (const [issue, active] of updates) {
		const key = `security-notice:${serverId}:${issue}`;
		const [row] = await tx.select().from(settings).where(eq(settings.key, key));
		const parsed = noticeSchema.safeParse(row?.value);
		const next = nextSecurityNotice(
			parsed.success ? parsed.data : null,
			serverId,
			server,
			issue,
			active,
			now,
		);
		if (next)
			await tx
				.insert(settings)
				.values({ key, value: next })
				.onConflictDoUpdate({
					target: settings.key,
					set: { value: next, updatedAt: now },
				});
	}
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
