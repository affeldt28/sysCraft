import '@tanstack/react-start/server-only';
import { builtInPhpVersions, defaultPhpVersion, phpVersionSchema } from '@syscraft/api-contract';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import { auditEvents, projects, settings, websites } from './db/schema';
import { ControlError } from './errors';
import { createNotification } from './notifications';

type DbTx = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];
const catalogKey = 'php-versions';
const releasesKey = 'php-releases';
const checkInterval = 24 * 60 * 60 * 1000;
const releaseSchema = z
	.object({
		branch: phpVersionSchema,
		latest: z.string().regex(/^[1-9][0-9]?\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]*)$/),
		state: z.enum(['stable', 'security', 'eol']),
	})
	.refine((release) => release.latest.startsWith(`${release.branch}.`));

function compareVersions(left: string, right: string) {
	const [leftMajor = 0, leftMinor = 0, leftPatch = 0] = left.split('.').map(Number);
	const [rightMajor = 0, rightMinor = 0, rightPatch = 0] = right.split('.').map(Number);
	return leftMajor - rightMajor || leftMinor - rightMinor || leftPatch - rightPatch;
}

export async function listPhpVersions(
	db: DbTx | ReturnType<typeof database>['db'] = database().db,
) {
	const [row] = await db.select().from(settings).where(eq(settings.key, catalogKey));
	const versions = phpVersionSchema.array().nonempty().safeParse(row?.value.versions).data;
	return [...new Set(versions ?? builtInPhpVersions)].sort(compareVersions);
}

export async function assertPhpVersionRegistered(version: string, tx?: DbTx) {
	if (tx) await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824)`);
	if (!(await listPhpVersions(tx)).includes(version)) throw new ControlError('validation_error');
}

export async function registerPhpVersion(raw: string, actor: string) {
	const version = phpVersionSchema.parse(raw);
	if ((await listPhpVersions()).includes(version)) return { status: 'registered' } as const;

	// Match the official stable branch tags used by the agent in hosting.rs.
	const tags = [`php${version}-apache`, `cli-php${version}`];
	const checks = await Promise.allSettled(
		tags.map((tag) =>
			fetch(
				`https://hub.docker.com/v2/namespaces/library/repositories/wordpress/tags/${tag}`,
				{ method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(8000) },
			),
		),
	);
	if (checks.some((check) => check.status === 'fulfilled' && check.value.status === 404))
		return { status: 'missing_images' } as const;
	if (checks.some((check) => check.status === 'rejected' || !check.value.ok))
		return { status: 'registry_unavailable' } as const;

	return database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824)`);
		const versions = await listPhpVersions(tx);
		if (!versions.includes(version)) {
			const value = { versions: [...versions, version].sort(compareVersions) };
			await tx
				.insert(settings)
				.values({ key: catalogKey, value })
				.onConflictDoUpdate({
					target: settings.key,
					set: { value, updatedAt: new Date() },
				});
			await tx.insert(auditEvents).values({
				id: crypto.randomUUID(),
				actor,
				action: 'php.version.register',
				resourceType: 'settings',
				resourceId: catalogKey,
				result: 'Success',
				metadata: { version },
			});
		}
		return { status: 'registered' } as const;
	});
}

export async function unregisterPhpVersion(raw: string, actor: string) {
	const version = phpVersionSchema.parse(raw);
	return database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824)`);
		const versions = await listPhpVersions(tx);
		if (!versions.includes(version)) return { status: 'unregistered' } as const;

		const [general] = await tx.select().from(settings).where(eq(settings.key, 'general'));
		const currentDefault =
			phpVersionSchema.safeParse(general?.value.defaultPhpVersion).data ?? defaultPhpVersion;
		if (currentDefault === version) return { status: 'global_default' } as const;

		const [project] = await tx
			.select({ id: projects.id })
			.from(projects)
			.where(and(isNull(projects.deletedAt), eq(projects.defaultPhpVersion, version)))
			.limit(1);
		if (project) return { status: 'project_default' } as const;

		const [site] = await tx
			.select({ id: websites.id })
			.from(websites)
			.where(
				and(
					eq(websites.type, 'wordpress'),
					isNull(websites.deletedAt),
					ne(websites.desiredState, 'deleted'),
					or(
						sql`${websites.runtime} #>> '{php,version}' = ${version}`,
						sql`${websites.observation} #>> '{runtime,php,version}' = ${version}`,
					),
				),
			)
			.limit(1);
		if (site) return { status: 'website_in_use' } as const;

		const value = { versions: versions.filter((branch) => branch !== version) };
		await tx
			.insert(settings)
			.values({ key: catalogKey, value })
			.onConflictDoUpdate({
				target: settings.key,
				set: { value, updatedAt: new Date() },
			});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'php.version.unregister',
			resourceType: 'settings',
			resourceId: catalogKey,
			result: 'Success',
			metadata: { version },
		});
		return { status: 'unregistered' } as const;
	});
}

const cachedReleases = z.array(releaseSchema);

export async function getPhpReleaseStatus() {
	const [row] = await database().db.select().from(settings).where(eq(settings.key, releasesKey));
	const releases = cachedReleases.safeParse(row?.value.releases);
	schedulePhpReleaseMonitoring();
	return {
		releases: releases.data ?? [],
		checkedAt: releases.success && row ? row.updatedAt.toISOString() : null,
	};
}

export async function checkPhpReleases(now = new Date()) {
	const [cached] = await database()
		.db.select()
		.from(settings)
		.where(eq(settings.key, releasesKey));
	if (
		cached &&
		cachedReleases.safeParse(cached.value.releases).success &&
		now.getTime() - cached.updatedAt.getTime() < checkInterval
	)
		return;
	const response = await fetch('https://www.php.net/releases/branches.php', {
		redirect: 'error',
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) throw new Error('PHP release feed unavailable');
	const payload = z.array(z.unknown()).parse(await response.json());
	const releases = payload
		.flatMap((entry) => {
			const parsed = releaseSchema.safeParse(entry);
			return parsed.success ? [parsed.data] : [];
		})
		.sort((a, b) => compareVersions(a.branch, b.branch));
	if (!releases.some(({ state }) => state !== 'eol'))
		throw new Error('PHP release feed contains no supported branches');

	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824)`);
		const [current] = await tx.select().from(settings).where(eq(settings.key, releasesKey));
		if (
			current &&
			cachedReleases.safeParse(current.value.releases).success &&
			now.getTime() - current.updatedAt.getTime() < checkInterval
		)
			return;
		const history =
			z.record(phpVersionSchema, z.string()).safeParse(current?.value.latest).data ?? {};
		const majors = new Set(Object.keys(history).map((branch) => branch.split('.')[0]));
		for (const { branch, latest, state } of releases) {
			if (state === 'eol') continue;
			const previous = history[branch];
			if (previous && compareVersions(latest, previous) <= 0) continue;
			const major = branch.split('.')[0];
			if (current) {
				const title = !majors.has(major)
					? `New PHP major version available: ${latest}`
					: !previous
						? `New PHP version available: ${latest}`
						: `PHP ${latest} released`;
				await createNotification(tx, {
					category: 'system',
					severity: 'info',
					resourceType: 'php',
					resourceId: branch,
					title,
					message: `PHP ${latest} is available upstream. Open PHP runtimes to manage versions. Deploying a branch requires matching WordPress images.`,
				});
			}
			history[branch] = latest;
			majors.add(major);
		}
		const value = { latest: history, releases };
		await tx
			.insert(settings)
			.values({ key: releasesKey, value, updatedAt: now })
			.onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } });
	});
}

let nextCheck = 0;
export function schedulePhpReleaseMonitoring() {
	if (process.env.NODE_ENV === 'test' || Date.now() < nextCheck) return;
	nextCheck = Date.now() + 60 * 60 * 1000;
	void checkPhpReleases().catch(() =>
		import('./logger').then(({ logEvent }) =>
			logEvent('warn', 'syscraft-worker', 'php_release_check_failed', {}),
		),
	);
}
