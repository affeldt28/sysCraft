import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import {
	type ProjectCreate,
	type ProjectStatus,
	type ProjectUpdate,
	type PublicProject,
	projectCreateSchema,
	projectUpdateSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import { auditEvents, projects, servers, user, websiteDomains, websites } from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { assertPhpVersionRegistered } from './php-versions';
import { accessibleProjectIds, accessibleWebsiteIds, requirePermission } from './rbac';
import { publicWebsite } from './websites';

type DbTx = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

function slugifyProjectName(name: string): string {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 54)
		.replace(/-+$/, '');
	return slug || 'project';
}

async function allocateProjectSlug(
	tx: DbTx,
	name: string,
	requestedSlug?: string,
): Promise<string> {
	if (requestedSlug) {
		const [existing] = await tx
			.select({ id: projects.id })
			.from(projects)
			.where(eq(projects.slug, requestedSlug))
			.limit(1);
		if (existing) throw new ControlError('conflict');
		return requestedSlug;
	}
	const base = slugifyProjectName(name);
	const [baseTaken] = await tx
		.select({ id: projects.id })
		.from(projects)
		.where(eq(projects.slug, base))
		.limit(1);
	if (!baseTaken) return base;
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const candidate = `${base}-${randomBytes(3).toString('hex')}`;
		const [taken] = await tx
			.select({ id: projects.id })
			.from(projects)
			.where(eq(projects.slug, candidate))
			.limit(1);
		if (!taken) return candidate;
	}
	throw new ControlError('conflict');
}

function toPublicProject(
	row: typeof projects.$inferSelect,
	serverName: string | undefined,
	domainCount: number,
): PublicProject {
	return {
		id: row.id,
		name: row.name,
		slug: row.slug,
		description: row.description,
		serverId: row.serverId,
		...(serverName ? { serverName } : {}),
		status: (row.status === 'suspended' ? 'suspended' : 'active') as ProjectStatus,
		domainCount,
		defaultPhpVersion: row.defaultPhpVersion,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listProjects(actorId?: string) {
	const db = database().db;
	const [allowedProjectIds, allowedWebsiteIds] = actorId
		? await Promise.all([
				accessibleProjectIds(actorId, 'projects.read'),
				accessibleWebsiteIds(actorId, 'websites.read'),
			])
		: (['all', 'all'] as const);
	if (allowedProjectIds !== 'all' && allowedProjectIds.length === 0) return [];
	const rows = await db
		.select({ project: projects, serverName: servers.name })
		.from(projects)
		.innerJoin(servers, eq(servers.id, projects.serverId))
		.where(
			and(
				isNull(projects.deletedAt),
				allowedProjectIds === 'all' ? undefined : inArray(projects.id, allowedProjectIds),
			),
		)
		.orderBy(desc(projects.createdAt));

	const allowedWebsiteSet = allowedWebsiteIds === 'all' ? null : new Set(allowedWebsiteIds);
	const siteRows = await db
		.select({
			id: websites.id,
			name: websites.name,
			type: websites.type,
			title: websites.title,
			primaryDomain: websites.primaryDomain,
			serverId: websites.serverId,
			projectId: websites.projectId,
			observedState: websites.observedState,
			provisioningStatus: websites.provisioningStatus,
			serverName: servers.name,
		})
		.from(websites)
		.innerJoin(servers, eq(servers.id, websites.serverId))
		.where(
			and(
				isNotNull(websites.projectId),
				isNull(websites.deletedAt),
				ne(websites.desiredState, 'deleted'),
			),
		)
		.orderBy(desc(websites.createdAt));

	const sitesByProject = new Map<string, typeof siteRows>();
	for (const site of siteRows) {
		if (!site.projectId) continue;
		if (allowedWebsiteSet && !allowedWebsiteSet.has(site.id)) continue;
		const list = sitesByProject.get(site.projectId) ?? [];
		list.push(site);
		sitesByProject.set(site.projectId, list);
	}

	return rows.map(({ project, serverName }) => {
		const projectSites = sitesByProject.get(project.id) ?? [];
		return {
			...toPublicProject(project, serverName, projectSites.length),
			websites: projectSites.map(({ projectId: _projectId, ...rest }) => rest),
		};
	});
}

export async function getProject(id: string, actorId?: string) {
	z.uuid().parse(id);
	if (actorId) {
		await requirePermission(actorId, 'projects.read', { type: 'project', projectId: id });
	}
	const db = database().db;
	const [row] = await db
		.select({ project: projects, serverName: servers.name })
		.from(projects)
		.innerJoin(servers, eq(servers.id, projects.serverId))
		.where(and(eq(projects.id, id), isNull(projects.deletedAt)))
		.limit(1);
	if (!row) throw new ControlError('not_found');

	const allowedWebsiteIds = actorId
		? await accessibleWebsiteIds(actorId, 'websites.read')
		: 'all';
	const allowedWebsiteSet = allowedWebsiteIds === 'all' ? null : new Set(allowedWebsiteIds);

	const siteRows = (
		await db
			.select({ site: websites, serverName: servers.name })
			.from(websites)
			.innerJoin(servers, eq(servers.id, websites.serverId))
			.where(
				and(
					eq(websites.projectId, id),
					isNull(websites.deletedAt),
					ne(websites.desiredState, 'deleted'),
				),
			)
			.orderBy(desc(websites.createdAt))
	).filter(({ site }) => !allowedWebsiteSet || allowedWebsiteSet.has(site.id));

	const siteIds = siteRows.map((entry) => entry.site.id);
	const domainRows = siteIds.length
		? await db.select().from(websiteDomains).where(inArray(websiteDomains.websiteId, siteIds))
		: [];
	const domainsByWebsite = new Map<string, (typeof domainRows)[number][]>();
	for (const domain of domainRows) {
		const list = domainsByWebsite.get(domain.websiteId) ?? [];
		list.push(domain);
		domainsByWebsite.set(domain.websiteId, list);
	}

	const projectWebsites = siteRows.map(({ site, serverName }) => ({
		...publicWebsite(site),
		serverName,
		domains: (domainsByWebsite.get(site.id) ?? []).map((domain) => ({
			hostname: domain.hostname,
			primary: domain.primary,
			tlsRequested: domain.tlsRequested,
		})),
	}));

	return {
		...toPublicProject(row.project, row.serverName, projectWebsites.length),
		websites: projectWebsites,
	};
}

export async function createProject(value: ProjectCreate, actor: string) {
	await requirePermission(actor, 'projects.manage');
	const input = projectCreateSchema.parse(value);
	const host = await server(input.serverId);
	const id = crypto.randomUUID();
	const created = await database().db.transaction(async (tx) => {
		const slug = await allocateProjectSlug(tx, input.name, input.slug);
		const [inserted] = await tx
			.insert(projects)
			.values({
				id,
				name: input.name,
				slug,
				description: input.description,
				serverId: host.id,
				status: 'active',
				createdBy: actor,
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'project.create',
			resourceType: 'project',
			resourceId: id,
			result: 'Success',
			metadata: { serverId: host.id, slug },
		});
		return inserted!;
	});
	return {
		...toPublicProject(created, host.name, 0),
		websites: [],
	};
}

export async function updateProject(value: ProjectUpdate, actor: string) {
	const input = projectUpdateSchema.parse(value);
	await requirePermission(actor, 'projects.manage', { type: 'project', projectId: input.id });
	if (input.serverId) {
		await server(input.serverId);
	}
	await database().db.transaction(async (tx) => {
		if (input.defaultPhpVersion) await assertPhpVersionRegistered(input.defaultPhpVersion, tx);
		const [existing] = await tx
			.select()
			.from(projects)
			.where(and(eq(projects.id, input.id), isNull(projects.deletedAt)))
			.limit(1);
		if (!existing) throw new ControlError('not_found');
		await tx
			.update(projects)
			.set({
				...(input.name !== undefined ? { name: input.name } : {}),
				...(input.description !== undefined ? { description: input.description } : {}),
				...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
				...(input.status !== undefined ? { status: input.status } : {}),
				...(input.defaultPhpVersion !== undefined
					? { defaultPhpVersion: input.defaultPhpVersion }
					: {}),
				updatedAt: new Date(),
			})
			.where(eq(projects.id, input.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'project.update',
			resourceType: 'project',
			resourceId: input.id,
			result: 'Success',
		});
	});
	return await getProject(input.id, actor);
}

export async function deleteProject(id: string, actor: string) {
	z.uuid().parse(id);
	await requirePermission(actor, 'projects.manage', { type: 'project', projectId: id });
	await database().db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(projects)
			.where(and(eq(projects.id, id), isNull(projects.deletedAt)))
			.limit(1);
		if (!existing) throw new ControlError('not_found');
		const [attachedWebsite] = await tx
			.select({ id: websites.id })
			.from(websites)
			.where(
				and(
					eq(websites.projectId, id),
					isNull(websites.deletedAt),
					ne(websites.desiredState, 'deleted'),
				),
			)
			.limit(1);
		if (attachedWebsite) throw new ControlError('conflict');
		const now = new Date();
		await tx
			.update(projects)
			.set({ deletedAt: now, updatedAt: now })
			.where(eq(projects.id, id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'project.delete',
			resourceType: 'project',
			resourceId: id,
			result: 'Success',
		});
	});
	return { id, deleted: true as const };
}
