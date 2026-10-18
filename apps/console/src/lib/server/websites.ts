import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { type WebsiteCreate, type WebsiteRuntime, websiteCreateSchema } from '@ferrix/api-contract';
import { and, desc, eq } from 'drizzle-orm';
import { database } from './db';
import {
	auditEvents,
	dockerResources,
	hostingInfrastructure,
	operations,
	websiteComponents,
	websiteDomains,
	websites,
} from './db/schema';
import { enrollments } from './enrollment';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';

export const wordpressRuntime = {
	type: 'wordpress' as const,
	defaultConfiguration: {
		type: 'wordpress',
		version_policy: 'stable',
		php: {
			version: '8.4',
			memory_mib: 128,
			upload_mib: 64,
			execution_seconds: 60,
			opcache: true,
		},
		cpu_cores: 1,
		memory_mib: 512,
		restart_policy: 'unless-stopped',
	} satisfies WebsiteRuntime,
	components: [
		'WordPress / Apache',
		'Persistent files volume',
		'Private network',
		'Database and restricted user on shared MariaDB',
		'Hostname route on shared HTTP proxy',
	],
};
export function publicWebsite(row: typeof websites.$inferSelect) {
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		title: row.title,
		description: row.description,
		primaryDomain: row.primaryDomain,
		serverId: row.serverId,
		runtime: row.runtime,
		desiredState: row.desiredState,
		observedState: row.observedState,
		provisioningStatus: row.provisioningStatus,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		lastDeploymentAt: row.lastDeploymentAt?.toISOString() ?? null,
		observation: row.observation,
	};
}
export async function listWebsites() {
	return (await database().db.select().from(websites).orderBy(desc(websites.createdAt))).map(
		publicWebsite,
	);
}
export async function website(id: string) {
	const [row] = await database().db.select().from(websites).where(eq(websites.id, id));
	if (!row) throw new ControlError('not_found');
	return row;
}
export async function websiteDetails(id: string) {
	const row = await website(id);
	return {
		...publicWebsite(row),
		domains: await database()
			.db.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, id)),
		components: await database()
			.db.select()
			.from(websiteComponents)
			.where(eq(websiteComponents.websiteId, id)),
	};
}
export function decodeWebsiteSecrets(value: string) {
	return unseal(value) as {
		database_password: string;
		admin_password: string;
		admin_username: string;
		admin_email: string;
		language: string;
		salts: Record<string, string>;
	};
}
export async function createWebsite(value: WebsiteCreate, actor: string) {
	const input = websiteCreateSchema.parse(value),
		hash = fingerprint(input),
		host = await server(input.serverId),
		identity = enrollments(process.env)[host.endpointRef]?.identity;
	if (!identity) throw new ControlError('agent_unavailable');
	const created = await database().db.transaction(async (tx) => {
		await tx.execute((await import('drizzle-orm')).sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(websites)
			.where(eq(websites.creationKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.creationFingerprint !== hash || duplicate.createdBy !== actor)
				throw new ControlError('validation_error');
			return duplicate;
		}
		const hosts = [
			input.hostname,
			...(input.developmentHostname ? [input.developmentHostname] : []),
		];
		for (const hostname of hosts) {
			if (
				(
					await tx
						.select()
						.from(websiteDomains)
						.where(eq(websiteDomains.hostname, hostname))
				)[0]
			)
				throw new ControlError('conflict');
		}
		const id = crypto.randomUUID();
		await tx
			.insert(dockerResources)
			.values({
				id,
				serverId: host.id,
				serverIdentity: identity,
				projectId: id,
				kind: 'website',
				name: input.name,
			});
		await tx
			.insert(hostingInfrastructure)
			.values({
				serverId: host.id,
				encryptedSecrets: seal({ database_password: randomBytes(32).toString('hex') }),
			})
			.onConflictDoNothing();
		const salts = Object.fromEntries(
			[
				'AUTH_KEY',
				'SECURE_AUTH_KEY',
				'LOGGED_IN_KEY',
				'NONCE_KEY',
				'AUTH_SALT',
				'SECURE_AUTH_SALT',
				'LOGGED_IN_SALT',
				'NONCE_SALT',
			].map((key) => [key, randomBytes(32).toString('hex')]),
		);
		const [row] = await tx
			.insert(websites)
			.values({
				id,
				name: input.name,
				title: input.title,
				description: input.description,
				primaryDomain: input.hostname,
				serverId: host.id,
				runtime: input.runtime,
				createdBy: actor,
				creationKey: input.idempotencyKey,
				creationFingerprint: hash,
				encryptedSecrets: seal({
					database_password: randomBytes(32).toString('hex'),
					admin_password: input.adminPassword,
					admin_username: input.adminUsername,
					admin_email: input.adminEmail,
					language: input.language,
					salts,
				}),
			})
			.returning();
		await tx
			.insert(websiteDomains)
			.values(
				hosts.map((hostname) => ({
					hostname,
					websiteId: id,
					primary: hostname === input.hostname,
				})),
			);
		await tx
			.insert(auditEvents)
			.values({
				id: crypto.randomUUID(),
				actor,
				action: 'website.reserve',
				resourceType: 'website',
				resourceId: id,
				result: 'Pending',
				metadata: { serverId: host.id },
			});
		return row!;
	});
	return publicWebsite(created);
}
