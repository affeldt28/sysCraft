import '@tanstack/react-start/server-only';
import {
	PERMISSIONS,
	type Permission,
	type PublicRole,
	type PublicRoleAssignment,
	type PublicUserSummary,
	type RoleAssignmentUpsert,
	type RoleCreate,
	type RoleUpdate,
	roleAssignmentUpsertSchema,
	roleCreateSchema,
	roleUpdateSchema,
	type ScopedAccessList,
	SYSTEM_ROLES,
	type UserCreate,
	type UserPasswordReset,
	type UserUpdate,
	userCreateSchema,
	userPasswordResetSchema,
	userUpdateSchema,
} from '@syscraft/api-contract';
import { hashPassword } from 'better-auth/crypto';
import { and, asc, desc, eq, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import {
	account,
	auditEvents,
	projects,
	roles,
	session,
	user,
	userRoleAssignments,
	websites,
} from './db/schema';
import { ControlError } from './errors';

export type AccessScope =
	| { type: 'project'; projectId: string }
	| { type: 'website'; websiteId: string };

interface LoadedActor {
	id: string;
	name: string;
	email: string;
	role: string;
	roleName: string;
	disabled: boolean;
	isAdmin: boolean;
}

const SYSTEM_ROLE_SLUGS = new Set(SYSTEM_ROLES.map((r) => r.slug));
const rolesCache = new WeakMap<object, Promise<Map<string, typeof roles.$inferSelect>>>();

export function invalidateRolesCache() {
	try {
		rolesCache.delete(database());
	} catch {
		/* Database may not be initialized yet. */
	}
}

function rolePermissions(row: typeof roles.$inferSelect | undefined): Set<Permission> {
	if (!row) return new Set();
	if (row.slug === 'admin') return new Set(PERMISSIONS);
	return new Set(row.permissions);
}

export async function ensureSystemRoles(): Promise<Map<string, typeof roles.$inferSelect>> {
	const dbHandle = database();
	const cached = rolesCache.get(dbHandle);
	if (cached) return cached;
	const pending = (async () => {
		const db = dbHandle.db;
		const existing = await db.select().from(roles);
		const bySlug = new Map(existing.map((r) => [r.slug, r]));
		const missing = SYSTEM_ROLES.filter((def) => !bySlug.has(def.slug));
		if (missing.length > 0) {
			await db
				.insert(roles)
				.values(
					missing.map((def) => ({
						id: def.id,
						slug: def.slug,
						name: def.name,
						description: def.description,
						isSystem: true,
						permissions: [...def.permissions],
					})),
				)
				.onConflictDoNothing();
			const reloaded = await db.select().from(roles);
			return new Map(reloaded.map((r) => [r.slug, r]));
		}
		return bySlug;
	})().catch((error) => {
		rolesCache.delete(dbHandle);
		throw error;
	});
	rolesCache.set(dbHandle, pending);
	return pending;
}

async function resolveRoleMap() {
	const bySlug = await ensureSystemRoles();
	const byId = new Map<string, typeof roles.$inferSelect>();
	for (const row of bySlug.values()) {
		byId.set(row.id, row);
	}
	return { bySlug, byId };
}

async function loadActiveActor(actorId: string): Promise<{
	actor: LoadedActor | null;
	bySlug: Map<string, typeof roles.$inferSelect>;
	byId: Map<string, typeof roles.$inferSelect>;
}> {
	const db = database().db;
	const [{ bySlug, byId }, [row]] = await Promise.all([
		resolveRoleMap(),
		db
			.select({
				id: user.id,
				name: user.name,
				email: user.email,
				role: user.role,
				disabled: user.disabled,
			})
			.from(user)
			.where(eq(user.id, actorId))
			.limit(1),
	]);
	if (!row || row.disabled) {
		return { actor: null, bySlug, byId };
	}
	const roleRow = bySlug.get(row.role) ?? byId.get(row.role);
	const isAdmin = row.role === 'admin' || roleRow?.slug === 'admin';
	return {
		actor: {
			id: row.id,
			name: row.name,
			email: row.email,
			role: row.role,
			roleName: roleRow?.name ?? row.role,
			disabled: row.disabled,
			isAdmin,
		},
		bySlug,
		byId,
	};
}

export async function resolveUserPermissions(
	actorId: string,
	scope?: AccessScope,
): Promise<Set<Permission>> {
	const { actor, bySlug, byId } = await loadActiveActor(actorId);
	if (!actor) return new Set();
	if (actor.isAdmin) return new Set(PERMISSIONS);

	const globalRole = bySlug.get(actor.role) ?? byId.get(actor.role);
	const globalPerms = rolePermissions(globalRole);
	if (!scope) return globalPerms;

	const db = database().db;
	if (scope.type === 'website') {
		const [[directWebsite], [siteRow]] = await Promise.all([
			db
				.select()
				.from(userRoleAssignments)
				.where(
					and(
						eq(userRoleAssignments.userId, actorId),
						eq(userRoleAssignments.scopeType, 'website'),
						eq(userRoleAssignments.websiteId, scope.websiteId),
					),
				)
				.limit(1),
			db
				.select({ projectId: websites.projectId })
				.from(websites)
				.where(eq(websites.id, scope.websiteId))
				.limit(1),
		]);
		if (directWebsite) {
			return rolePermissions(byId.get(directWebsite.roleId));
		}
		if (siteRow?.projectId) {
			const [projectAssignment] = await db
				.select()
				.from(userRoleAssignments)
				.where(
					and(
						eq(userRoleAssignments.userId, actorId),
						eq(userRoleAssignments.scopeType, 'project'),
						eq(userRoleAssignments.projectId, siteRow.projectId),
					),
				)
				.limit(1);
			if (projectAssignment) {
				return rolePermissions(byId.get(projectAssignment.roleId));
			}
		}
		return globalPerms;
	}

	const [projectAssignment] = await db
		.select()
		.from(userRoleAssignments)
		.where(
			and(
				eq(userRoleAssignments.userId, actorId),
				eq(userRoleAssignments.scopeType, 'project'),
				eq(userRoleAssignments.projectId, scope.projectId),
			),
		)
		.limit(1);
	const base = projectAssignment
		? rolePermissions(byId.get(projectAssignment.roleId))
		: new Set(globalPerms);

	if (!base.has('projects.read')) {
		const siteAssignments = await db
			.select({
				roleId: userRoleAssignments.roleId,
				projectId: websites.projectId,
			})
			.from(userRoleAssignments)
			.innerJoin(websites, eq(websites.id, userRoleAssignments.websiteId))
			.where(
				and(
					eq(userRoleAssignments.userId, actorId),
					eq(userRoleAssignments.scopeType, 'website'),
					eq(websites.projectId, scope.projectId),
					isNull(websites.deletedAt),
				),
			);
		for (const entry of siteAssignments) {
			if (rolePermissions(byId.get(entry.roleId)).has('websites.read')) {
				base.add('projects.read');
				break;
			}
		}
	}
	return base;
}

export async function hasPermission(
	actorId: string,
	permission: Permission,
	scope?: AccessScope,
): Promise<boolean> {
	const perms = await resolveUserPermissions(actorId, scope);
	return perms.has(permission);
}

export async function requirePermission(
	actorId: string,
	permission: Permission,
	scope?: AccessScope,
): Promise<LoadedActor> {
	const { actor } = await loadActiveActor(actorId);
	if (!actor) throw new ControlError('forbidden');
	if (actor.isAdmin) return actor;
	const allowed = await hasPermission(actorId, permission, scope);
	if (!allowed) throw new ControlError('forbidden');
	return actor;
}

export async function requireAnyPermission(
	actorId: string,
	permissions: readonly Permission[],
	scope?: AccessScope,
): Promise<LoadedActor> {
	const { actor } = await loadActiveActor(actorId);
	if (!actor) throw new ControlError('forbidden');
	if (actor.isAdmin) return actor;
	const resolved = await resolveUserPermissions(actorId, scope);
	if (!permissions.some((perm) => resolved.has(perm))) {
		throw new ControlError('forbidden');
	}
	return actor;
}

export async function accessibleWebsiteIds(
	actorId: string,
	permission: Permission = 'websites.read',
): Promise<'all' | string[]> {
	const { actor, bySlug, byId } = await loadActiveActor(actorId);
	if (!actor) return [];
	if (actor.isAdmin) return 'all';

	const db = database().db;
	const [allSites, assignments] = await Promise.all([
		db
			.select({ id: websites.id, projectId: websites.projectId })
			.from(websites)
			.where(isNull(websites.deletedAt)),
		db.select().from(userRoleAssignments).where(eq(userRoleAssignments.userId, actorId)),
	]);

	const globalAllowed = rolePermissions(bySlug.get(actor.role) ?? byId.get(actor.role)).has(
		permission,
	);
	const projectMap = new Map<string, boolean>();
	const websiteMap = new Map<string, boolean>();
	for (const item of assignments) {
		const allowed = rolePermissions(byId.get(item.roleId)).has(permission);
		if (item.scopeType === 'project' && item.projectId) {
			projectMap.set(item.projectId, allowed);
		} else if (item.scopeType === 'website' && item.websiteId) {
			websiteMap.set(item.websiteId, allowed);
		}
	}

	const visible: string[] = [];
	for (const site of allSites) {
		const direct = websiteMap.get(site.id);
		if (direct !== undefined) {
			if (direct) visible.push(site.id);
			continue;
		}
		if (site.projectId) {
			const proj = projectMap.get(site.projectId);
			if (proj !== undefined) {
				if (proj) visible.push(site.id);
				continue;
			}
		}
		if (globalAllowed) visible.push(site.id);
	}
	return visible;
}

export async function accessibleProjectIds(
	actorId: string,
	permission: Permission = 'projects.read',
): Promise<'all' | string[]> {
	const { actor, bySlug, byId } = await loadActiveActor(actorId);
	if (!actor) return [];
	if (actor.isAdmin) return 'all';

	const db = database().db;
	const [allProjects, allSites, assignments] = await Promise.all([
		db.select({ id: projects.id }).from(projects).where(isNull(projects.deletedAt)),
		db
			.select({ id: websites.id, projectId: websites.projectId })
			.from(websites)
			.where(and(isNull(websites.deletedAt), ne(websites.desiredState, 'deleted'))),
		db.select().from(userRoleAssignments).where(eq(userRoleAssignments.userId, actorId)),
	]);

	const globalAllowed = rolePermissions(bySlug.get(actor.role) ?? byId.get(actor.role)).has(
		permission,
	);
	const projectMap = new Map<string, boolean>();
	const projectsWithReadableWebsite = new Set<string>();
	const siteProjectById = new Map<string, string | null>(
		allSites.map((s) => [s.id, s.projectId]),
	);

	for (const item of assignments) {
		const perms = rolePermissions(byId.get(item.roleId));
		if (item.scopeType === 'project' && item.projectId) {
			projectMap.set(item.projectId, perms.has(permission));
		} else if (
			permission === 'projects.read' &&
			item.scopeType === 'website' &&
			item.websiteId &&
			perms.has('websites.read')
		) {
			const projectId = siteProjectById.get(item.websiteId);
			if (projectId) projectsWithReadableWebsite.add(projectId);
		}
	}

	const visible: string[] = [];
	for (const proj of allProjects) {
		if (permission === 'projects.read' && projectsWithReadableWebsite.has(proj.id)) {
			visible.push(proj.id);
			continue;
		}
		const explicit = projectMap.get(proj.id);
		if (explicit !== undefined) {
			if (explicit) visible.push(proj.id);
			continue;
		}
		if (globalAllowed) visible.push(proj.id);
	}
	return visible;
}

export async function getUserAccessSummary(actorId: string) {
	const { actor, bySlug, byId } = await loadActiveActor(actorId);
	if (!actor) return null;
	if (actor.isAdmin) {
		return {
			id: actor.id,
			name: actor.name,
			email: actor.email,
			role: actor.role,
			roleName: actor.roleName,
			isAdmin: true,
			permissions: [...PERMISSIONS] as Permission[],
			hasAnyProjectAccess: true,
			hasAnyWebsiteAccess: true,
		};
	}

	const globalPerms = rolePermissions(bySlug.get(actor.role) ?? byId.get(actor.role));
	const [projectIds, websiteIds] = await Promise.all([
		accessibleProjectIds(actor.id, 'projects.read'),
		accessibleWebsiteIds(actor.id, 'websites.read'),
	]);
	return {
		id: actor.id,
		name: actor.name,
		email: actor.email,
		role: actor.role,
		roleName: actor.roleName,
		isAdmin: false,
		permissions: [...globalPerms],
		hasAnyProjectAccess: projectIds === 'all' || projectIds.length > 0,
		hasAnyWebsiteAccess: websiteIds === 'all' || websiteIds.length > 0,
	};
}

export function requiredPermissionsForOperation(
	resourceType: string,
	operationType: string,
): Permission[] {
	if (resourceType === 'website') {
		if (operationType === 'website_delete') return ['websites.delete'];
		if (operationType === 'website_deploy') return ['websites.create'];
		if (operationType.startsWith('staging_')) return ['websites.staging'];
		if (operationType === 'website_clone') return ['websites.clone'];
		if (operationType === 'git_deploy') {
			return ['websites.create', 'websites.deployments', 'websites.environments'];
		}
		if (operationType === 'git_rollback') return ['websites.deployments'];
		if (operationType === 'website_configure') {
			return ['websites.manage', 'websites.environments'];
		}
		if (
			operationType === 'website_wordpress' ||
			operationType === 'website_container_maintenance'
		) {
			return ['websites.manage', 'websites.maintenance'];
		}
		return ['websites.manage'];
	}
	if (resourceType === 'backup_repository' && operationType === 'backup_clone_export') {
		return ['websites.clone', 'backups.manage'];
	}
	if (resourceType === 'database' || resourceType === 'database_instance') {
		return ['databases.manage'];
	}
	if (resourceType.startsWith('backup')) {
		return ['backups.manage'];
	}
	return ['infrastructure.manage'];
}

export async function assertActorAuthorizedForOperation(
	actorId: string,
	resourceType: string,
	resourceId: string,
	operationType: string,
): Promise<void> {
	const needed = requiredPermissionsForOperation(resourceType, operationType);
	const scope: AccessScope | undefined =
		resourceType === 'website' ? { type: 'website', websiteId: resourceId } : undefined;
	await requireAnyPermission(actorId, needed, scope);
}

async function toPublicAssignments(
	rows: Array<typeof userRoleAssignments.$inferSelect>,
): Promise<PublicRoleAssignment[]> {
	if (rows.length === 0) return [];
	const db = database().db;
	const [allUsers, { byId }, allProjects, allWebsites] = await Promise.all([
		db.select({ id: user.id, name: user.name, email: user.email }).from(user),
		resolveRoleMap(),
		db.select({ id: projects.id, name: projects.name }).from(projects),
		db
			.select({ id: websites.id, name: websites.name, primaryDomain: websites.primaryDomain })
			.from(websites),
	]);
	const userMap = new Map(allUsers.map((u) => [u.id, u]));
	const projectMap = new Map(allProjects.map((p) => [p.id, p]));
	const websiteMap = new Map(allWebsites.map((w) => [w.id, w]));

	return rows.map((row) => {
		const u = userMap.get(row.userId);
		const r = byId.get(row.roleId);
		const p = row.projectId ? projectMap.get(row.projectId) : undefined;
		const w = row.websiteId ? websiteMap.get(row.websiteId) : undefined;
		return {
			id: row.id,
			userId: row.userId,
			userName: u?.name ?? 'Unknown user',
			userEmail: u?.email ?? '',
			roleId: row.roleId,
			roleSlug: r?.slug ?? row.roleId,
			roleName: r?.name ?? row.roleId,
			scopeType: row.scopeType === 'website' ? 'website' : 'project',
			projectId: row.projectId ?? null,
			projectName: p?.name ?? null,
			websiteId: row.websiteId ?? null,
			websiteName: w?.name ?? null,
			websiteDomain: w?.primaryDomain ?? null,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
		};
	});
}

async function countActiveAdmins(): Promise<number> {
	const db = database().db;
	const rows = await db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.role, 'admin'), eq(user.disabled, false)));
	return rows.length;
}

export async function listUsers(actorId: string): Promise<PublicUserSummary[]> {
	await requirePermission(actorId, 'users.manage');
	const db = database().db;
	const [{ bySlug, byId }, allUsers, rawAssignments] = await Promise.all([
		resolveRoleMap(),
		db.select().from(user).orderBy(asc(user.createdAt)),
		db.select().from(userRoleAssignments).orderBy(desc(userRoleAssignments.createdAt)),
	]);
	const publicAssignments = await toPublicAssignments(rawAssignments);
	const byUser = new Map<string, PublicRoleAssignment[]>();
	for (const item of publicAssignments) {
		const list = byUser.get(item.userId) ?? [];
		list.push(item);
		byUser.set(item.userId, list);
	}
	return allUsers.map((row) => {
		const r = bySlug.get(row.role) ?? byId.get(row.role);
		return {
			id: row.id,
			name: row.name,
			email: row.email,
			role: row.role,
			roleName: r?.name ?? row.role,
			disabled: row.disabled,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
			assignments: byUser.get(row.id) ?? [],
		};
	});
}

export async function createUser(raw: UserCreate, actorId: string): Promise<PublicUserSummary> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = userCreateSchema.parse(raw);
	const { bySlug } = await resolveRoleMap();
	const roleRow = bySlug.get(input.role);
	if (!roleRow) throw new ControlError('not_found');
	if (!actor.isAdmin && roleRow.slug === 'admin') throw new ControlError('forbidden');

	const db = database().db;
	const [existing] = await db
		.select({ id: user.id })
		.from(user)
		.where(eq(user.email, input.email))
		.limit(1);
	if (existing) throw new ControlError('conflict');

	const id = crypto.randomUUID();
	const passwordHash = await hashPassword(input.password);
	const created = await db.transaction(async (tx) => {
		const [inserted] = await tx
			.insert(user)
			.values({
				id,
				name: input.name,
				email: input.email,
				emailVerified: true,
				role: roleRow.slug,
				disabled: false,
			})
			.returning();
		await tx.insert(account).values({
			id: crypto.randomUUID(),
			accountId: id,
			providerId: 'credential',
			userId: id,
			password: passwordHash,
		});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'user.create',
			resourceType: 'user',
			resourceId: id,
			result: 'Success',
			metadata: { role: roleRow.slug },
		});
		return inserted!;
	});

	return {
		id: created.id,
		name: created.name,
		email: created.email,
		role: created.role,
		roleName: roleRow.name,
		disabled: created.disabled,
		createdAt: created.createdAt.toISOString(),
		updatedAt: created.updatedAt.toISOString(),
		assignments: [],
	};
}

export async function updateUser(raw: UserUpdate, actorId: string): Promise<PublicUserSummary> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = userUpdateSchema.parse(raw);
	const db = database().db;
	const { bySlug } = await resolveRoleMap();

	const [target] = await db.select().from(user).where(eq(user.id, input.id)).limit(1);
	if (!target) throw new ControlError('not_found');

	const targetIsAdmin = target.role === 'admin';
	if (!actor.isAdmin && targetIsAdmin) throw new ControlError('forbidden');

	let nextRoleSlug = target.role;
	if (input.role !== undefined) {
		const nextRole = bySlug.get(input.role);
		if (!nextRole) throw new ControlError('not_found');
		if (!actor.isAdmin && nextRole.slug === 'admin') throw new ControlError('forbidden');
		nextRoleSlug = nextRole.slug;
	}

	const nextDisabled = input.disabled ?? target.disabled;
	if (target.id === actorId && nextDisabled) throw new ControlError('conflict');
	if (target.id === actorId && nextRoleSlug !== target.role) throw new ControlError('conflict');

	const demotingOrDisablingAdmin =
		targetIsAdmin && !target.disabled && (nextDisabled || nextRoleSlug !== 'admin');
	if (demotingOrDisablingAdmin && (await countActiveAdmins()) <= 1) {
		throw new ControlError('conflict');
	}

	if (input.email !== undefined && input.email !== target.email) {
		const [duplicate] = await db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.email, input.email), ne(user.id, target.id)))
			.limit(1);
		if (duplicate) throw new ControlError('conflict');
	}

	await db.transaction(async (tx) => {
		await tx
			.update(user)
			.set({
				...(input.name !== undefined ? { name: input.name } : {}),
				...(input.email !== undefined ? { email: input.email } : {}),
				...(input.role !== undefined ? { role: nextRoleSlug } : {}),
				...(input.disabled !== undefined ? { disabled: input.disabled } : {}),
				updatedAt: new Date(),
			})
			.where(eq(user.id, target.id));
		if (nextDisabled) {
			await tx.delete(session).where(eq(session.userId, target.id));
		}
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'user.update',
			resourceType: 'user',
			resourceId: target.id,
			result: 'Success',
			metadata: { role: nextRoleSlug, disabled: nextDisabled },
		});
	});

	const updated = (await listUsers(actorId)).find((u) => u.id === target.id);
	if (!updated) throw new ControlError('not_found');
	return updated;
}

export async function resetUserPassword(
	raw: UserPasswordReset,
	actorId: string,
): Promise<{ id: string; reset: true }> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = userPasswordResetSchema.parse(raw);
	const db = database().db;
	const [target] = await db.select().from(user).where(eq(user.id, input.id)).limit(1);
	if (!target) throw new ControlError('not_found');
	if (!actor.isAdmin && target.role === 'admin') throw new ControlError('forbidden');

	const passwordHash = await hashPassword(input.password);
	await db.transaction(async (tx) => {
		const [cred] = await tx
			.select({ id: account.id })
			.from(account)
			.where(and(eq(account.userId, target.id), eq(account.providerId, 'credential')))
			.limit(1);
		if (cred) {
			await tx
				.update(account)
				.set({ password: passwordHash, updatedAt: new Date() })
				.where(eq(account.id, cred.id));
		} else {
			await tx.insert(account).values({
				id: crypto.randomUUID(),
				accountId: target.id,
				providerId: 'credential',
				userId: target.id,
				password: passwordHash,
			});
		}
		await tx.delete(session).where(eq(session.userId, target.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'user.password_reset',
			resourceType: 'user',
			resourceId: target.id,
			result: 'Success',
		});
	});
	return { id: target.id, reset: true };
}

export async function deleteUser(
	userId: string,
	actorId: string,
): Promise<{ id: string; deleted: true }> {
	const actor = await requirePermission(actorId, 'users.manage');
	z.string().min(1).parse(userId);
	if (userId === actorId) throw new ControlError('conflict');

	const db = database().db;
	const [target] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
	if (!target) throw new ControlError('not_found');
	if (!actor.isAdmin && target.role === 'admin') throw new ControlError('forbidden');
	if (target.role === 'admin' && !target.disabled && (await countActiveAdmins()) <= 1) {
		throw new ControlError('conflict');
	}

	await db.transaction(async (tx) => {
		await tx.delete(user).where(eq(user.id, target.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'user.delete',
			resourceType: 'user',
			resourceId: target.id,
			result: 'Success',
		});
	});
	return { id: target.id, deleted: true };
}

export async function listRoles(actorId: string): Promise<PublicRole[]> {
	await requirePermission(actorId, 'users.manage');
	const db = database().db;
	const [{ bySlug }, allUsers, allAssignments] = await Promise.all([
		resolveRoleMap(),
		db.select({ role: user.role }).from(user),
		db.select({ roleId: userRoleAssignments.roleId }).from(userRoleAssignments),
	]);
	const userCounts = new Map<string, number>();
	for (const u of allUsers) {
		userCounts.set(u.role, (userCounts.get(u.role) ?? 0) + 1);
	}
	const assignmentCounts = new Map<string, number>();
	for (const a of allAssignments) {
		assignmentCounts.set(a.roleId, (assignmentCounts.get(a.roleId) ?? 0) + 1);
	}

	const systemOrder = new Map(SYSTEM_ROLES.map((r, i) => [r.slug, i]));
	return [...bySlug.values()]
		.sort((a, b) => {
			const oa = systemOrder.get(a.slug);
			const ob = systemOrder.get(b.slug);
			if (oa !== undefined && ob !== undefined) return oa - ob;
			if (oa !== undefined) return -1;
			if (ob !== undefined) return 1;
			return a.name.localeCompare(b.name);
		})
		.map((r) => ({
			id: r.id,
			slug: r.slug,
			name: r.name,
			description: r.description,
			isSystem: r.isSystem,
			permissions: r.slug === 'admin' ? [...PERMISSIONS] : [...r.permissions],
			userCount: userCounts.get(r.slug) ?? 0,
			assignmentCount: assignmentCounts.get(r.id) ?? 0,
			createdAt: r.createdAt.toISOString(),
			updatedAt: r.updatedAt.toISOString(),
		}));
}

export async function createRole(raw: RoleCreate, actorId: string): Promise<PublicRole> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = roleCreateSchema.parse(raw);
	if (SYSTEM_ROLE_SLUGS.has(input.slug)) throw new ControlError('conflict');
	if (!actor.isAdmin && input.permissions.includes('users.manage')) {
		throw new ControlError('forbidden');
	}
	await ensureSystemRoles();
	const db = database().db;
	const [existing] = await db
		.select({ id: roles.id })
		.from(roles)
		.where(eq(roles.slug, input.slug))
		.limit(1);
	if (existing) throw new ControlError('conflict');

	const uniquePermissions = [...new Set(input.permissions)];
	const id = crypto.randomUUID();
	const inserted = await db.transaction(async (tx) => {
		const [row] = await tx
			.insert(roles)
			.values({
				id,
				slug: input.slug,
				name: input.name,
				description: input.description,
				isSystem: false,
				permissions: uniquePermissions,
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'role.create',
			resourceType: 'role',
			resourceId: id,
			result: 'Success',
			metadata: { slug: input.slug },
		});
		return row!;
	});
	invalidateRolesCache();

	return {
		id: inserted.id,
		slug: inserted.slug,
		name: inserted.name,
		description: inserted.description,
		isSystem: inserted.isSystem,
		permissions: [...inserted.permissions],
		userCount: 0,
		assignmentCount: 0,
		createdAt: inserted.createdAt.toISOString(),
		updatedAt: inserted.updatedAt.toISOString(),
	};
}

export async function updateRole(raw: RoleUpdate, actorId: string): Promise<PublicRole> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = roleUpdateSchema.parse(raw);
	await ensureSystemRoles();
	const db = database().db;
	const [target] = await db.select().from(roles).where(eq(roles.id, input.id)).limit(1);
	if (!target) throw new ControlError('not_found');
	if (target.slug === 'admin') throw new ControlError('forbidden');
	if (
		!actor.isAdmin &&
		(target.permissions.includes('users.manage') || input.permissions?.includes('users.manage'))
	) {
		throw new ControlError('forbidden');
	}

	const uniquePermissions =
		input.permissions !== undefined ? [...new Set(input.permissions)] : undefined;
	await db.transaction(async (tx) => {
		await tx
			.update(roles)
			.set({
				...(input.name !== undefined ? { name: input.name } : {}),
				...(input.description !== undefined ? { description: input.description } : {}),
				...(uniquePermissions !== undefined ? { permissions: uniquePermissions } : {}),
				updatedAt: new Date(),
			})
			.where(eq(roles.id, target.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'role.update',
			resourceType: 'role',
			resourceId: target.id,
			result: 'Success',
			metadata: { slug: target.slug },
		});
	});
	invalidateRolesCache();

	const found = (await listRoles(actorId)).find((r) => r.id === target.id);
	if (!found) throw new ControlError('not_found');
	return found;
}

export async function deleteRole(
	roleId: string,
	actorId: string,
): Promise<{ id: string; deleted: true }> {
	await requirePermission(actorId, 'users.manage');
	z.string().min(1).parse(roleId);
	await ensureSystemRoles();
	const db = database().db;
	const [target] = await db.select().from(roles).where(eq(roles.id, roleId)).limit(1);
	if (!target) throw new ControlError('not_found');
	if (target.isSystem) throw new ControlError('forbidden');

	const [[usedByUser], [usedByAssignment]] = await Promise.all([
		db.select({ id: user.id }).from(user).where(eq(user.role, target.slug)).limit(1),
		db
			.select({ id: userRoleAssignments.id })
			.from(userRoleAssignments)
			.where(eq(userRoleAssignments.roleId, target.id))
			.limit(1),
	]);
	if (usedByUser || usedByAssignment) throw new ControlError('conflict');

	await db.transaction(async (tx) => {
		await tx.delete(roles).where(eq(roles.id, target.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'role.delete',
			resourceType: 'role',
			resourceId: target.id,
			result: 'Success',
			metadata: { slug: target.slug },
		});
	});
	invalidateRolesCache();
	return { id: target.id, deleted: true };
}

export async function upsertRoleAssignment(
	raw: RoleAssignmentUpsert,
	actorId: string,
): Promise<PublicRoleAssignment> {
	const actor = await requirePermission(actorId, 'users.manage');
	const input = roleAssignmentUpsertSchema.parse(raw);
	const db = database().db;
	const { bySlug, byId } = await resolveRoleMap();

	const [[targetUser], roleRow] = await Promise.all([
		db.select({ id: user.id, role: user.role }).from(user).where(eq(user.id, input.userId)),
		Promise.resolve(byId.get(input.roleId) ?? bySlug.get(input.roleId)),
	]);
	if (!targetUser) throw new ControlError('not_found');
	if (!roleRow) throw new ControlError('not_found');
	if (roleRow.slug === 'admin') throw new ControlError('forbidden');
	if (
		!actor.isAdmin &&
		(targetUser.role === 'admin' || roleRow.permissions.includes('users.manage'))
	) {
		throw new ControlError('forbidden');
	}

	if (input.scopeType === 'project') {
		const [proj] = await db
			.select({ id: projects.id })
			.from(projects)
			.where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)))
			.limit(1);
		if (!proj) throw new ControlError('not_found');
	} else {
		const [site] = await db
			.select({ id: websites.id })
			.from(websites)
			.where(and(eq(websites.id, input.websiteId), isNull(websites.deletedAt)))
			.limit(1);
		if (!site) throw new ControlError('not_found');
	}

	const saved = await db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(userRoleAssignments)
			.where(
				input.scopeType === 'project'
					? and(
							eq(userRoleAssignments.userId, input.userId),
							eq(userRoleAssignments.scopeType, 'project'),
							eq(userRoleAssignments.projectId, input.projectId),
						)
					: and(
							eq(userRoleAssignments.userId, input.userId),
							eq(userRoleAssignments.scopeType, 'website'),
							eq(userRoleAssignments.websiteId, input.websiteId),
						),
			)
			.limit(1);
		const now = new Date();
		const id = existing?.id ?? crypto.randomUUID();
		const [row] = existing
			? await tx
					.update(userRoleAssignments)
					.set({ roleId: roleRow.id, updatedAt: now })
					.where(eq(userRoleAssignments.id, existing.id))
					.returning()
			: await tx
					.insert(userRoleAssignments)
					.values({
						id,
						userId: input.userId,
						roleId: roleRow.id,
						scopeType: input.scopeType,
						projectId: input.scopeType === 'project' ? input.projectId : null,
						websiteId: input.scopeType === 'website' ? input.websiteId : null,
						createdBy: actorId,
					})
					.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'role_assignment.upsert',
			resourceType: input.scopeType,
			resourceId: input.scopeType === 'project' ? input.projectId : input.websiteId,
			result: 'Success',
			metadata: { userId: input.userId, role: roleRow.slug },
		});
		return row!;
	});
	invalidateRolesCache();

	const mapped = await toPublicAssignments([saved]);
	if (!mapped[0]) throw new ControlError('internal_error');
	return mapped[0];
}

export async function deleteRoleAssignment(
	id: string,
	actorId: string,
): Promise<{ id: string; deleted: true }> {
	const actor = await requirePermission(actorId, 'users.manage');
	z.uuid().parse(id);
	const db = database().db;
	const [existing] = await db
		.select()
		.from(userRoleAssignments)
		.where(eq(userRoleAssignments.id, id))
		.limit(1);
	if (!existing) throw new ControlError('not_found');

	if (!actor.isAdmin) {
		const [targetUser] = await db
			.select({ role: user.role })
			.from(user)
			.where(eq(user.id, existing.userId))
			.limit(1);
		if (targetUser?.role === 'admin') throw new ControlError('forbidden');
	}

	await db.transaction(async (tx) => {
		await tx.delete(userRoleAssignments).where(eq(userRoleAssignments.id, existing.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: actorId,
			action: 'role_assignment.delete',
			resourceType: existing.scopeType,
			resourceId: existing.projectId ?? existing.websiteId ?? null,
			result: 'Success',
			metadata: { userId: existing.userId },
		});
	});
	return { id: existing.id, deleted: true };
}

export async function listScopedAssignments(
	scope: AccessScope,
	actorId: string,
): Promise<ScopedAccessList> {
	await requirePermission(actorId, 'users.manage');
	const db = database().db;

	if (scope.type === 'project') {
		z.uuid().parse(scope.projectId);
		const directRows = await db
			.select()
			.from(userRoleAssignments)
			.where(
				and(
					eq(userRoleAssignments.scopeType, 'project'),
					eq(userRoleAssignments.projectId, scope.projectId),
				),
			)
			.orderBy(desc(userRoleAssignments.createdAt));
		return {
			scopeType: 'project',
			targetId: scope.projectId,
			direct: await toPublicAssignments(directRows),
			inherited: [],
		};
	}

	z.uuid().parse(scope.websiteId);
	const [site] = await db
		.select({ id: websites.id, projectId: websites.projectId })
		.from(websites)
		.where(eq(websites.id, scope.websiteId))
		.limit(1);
	if (!site) throw new ControlError('not_found');

	const directRows = await db
		.select()
		.from(userRoleAssignments)
		.where(
			and(
				eq(userRoleAssignments.scopeType, 'website'),
				eq(userRoleAssignments.websiteId, scope.websiteId),
			),
		)
		.orderBy(desc(userRoleAssignments.createdAt));

	const inheritedRows = site.projectId
		? await db
				.select()
				.from(userRoleAssignments)
				.where(
					and(
						eq(userRoleAssignments.scopeType, 'project'),
						eq(userRoleAssignments.projectId, site.projectId),
					),
				)
				.orderBy(desc(userRoleAssignments.createdAt))
		: [];

	const [direct, inherited] = await Promise.all([
		toPublicAssignments(directRows),
		toPublicAssignments(inheritedRows),
	]);
	return {
		scopeType: 'website',
		targetId: scope.websiteId,
		direct,
		inherited: inherited.map((item) => ({ ...item, inheritedFromProject: true })),
	};
}
