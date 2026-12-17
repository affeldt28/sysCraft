import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { authOptions } from './auth';
import { closeDatabase, database, initializeDatabase } from './db';
import * as schema from './db/schema';
import { dockerResources, servers, session, user, websites } from './db/schema';
import { createProject, getProject, listProjects } from './projects';
import {
	accessibleWebsiteIds,
	assertActorAuthorizedForOperation,
	createRole,
	createUser,
	deleteRole,
	deleteRoleAssignment,
	deleteUser,
	getUserAccessSummary,
	hasPermission,
	listRoles,
	listScopedAssignments,
	listUsers,
	requirePermission,
	resetUserPassword,
	updateRole,
	updateUser,
	upsertRoleAssignment,
} from './rbac';
import { listWebsites, wordpressRuntime } from './websites';

it('manages users, custom roles, Better Auth login, project/site role overrides, and anti-escalation', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-rbac-test-'));
	const previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'r'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'k'.repeat(64);
	delete process.env.SYSCRAFT_AGENTS;

	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values({
			id: 'rbac-admin',
			name: 'Root Admin',
			email: 'root@syscraft.test',
			emailVerified: true,
			role: 'admin',
			disabled: false,
		});
		const [host] = await db.select().from(servers);
		expect(host).toBeTruthy();

		// 1. Built-in system roles seed cleanly.
		const seededRoles = await listRoles('rbac-admin');
		expect(seededRoles.map((r) => r.slug)).toEqual([
			'admin',
			'webmaster',
			'developer',
			'viewer',
			'member',
		]);

		// 2. Create two projects and three websites (A1, A2 in Project A; B1 in Project B).
		const projectA = await createProject(
			{ name: 'Project Alpha', description: 'Alpha workspace', serverId: host!.id },
			'rbac-admin',
		);
		const projectB = await createProject(
			{ name: 'Project Beta', description: 'Beta workspace', serverId: host!.id },
			'rbac-admin',
		);

		const siteA1 = crypto.randomUUID();
		const siteA2 = crypto.randomUUID();
		const siteB1 = crypto.randomUUID();
		for (const [id, name, domain, projectId] of [
			[siteA1, 'alpha-one', 'one.alpha.test', projectA.id],
			[siteA2, 'alpha-two', 'two.alpha.test', projectA.id],
			[siteB1, 'beta-one', 'one.beta.test', projectB.id],
		] as const) {
			await db.insert(dockerResources).values({
				id,
				serverId: host!.id,
				serverIdentity: 'test-agent',
				projectId,
				kind: 'website',
				name,
			});
			await db.insert(websites).values({
				id,
				name,
				type: 'wordpress',
				title: name,
				description: '',
				primaryDomain: domain,
				serverId: host!.id,
				projectId,
				runtime: wordpressRuntime.defaultConfiguration,
				desiredState: 'running',
				observedState: 'running',
				provisioningStatus: 'Succeeded',
				createdBy: 'rbac-admin',
				encryptedSecrets: '{}',
				creationKey: `key-${id}`,
				creationFingerprint: `fp-${id}`,
			});
		}

		// 3. Create a scoped user ('member') and verify real Better Auth credential sign-in.
		const bob = await createUser(
			{
				name: 'Bob Webmaster',
				email: 'bob@syscraft.test',
				password: 'initial-password-123!',
				role: 'member',
			},
			'rbac-admin',
		);
		expect(bob.role).toBe('member');
		expect(bob.roleName).toBe('Scoped User');

		const auth = betterAuth({
			...authOptions({
				BETTER_AUTH_URL: 'http://127.0.0.1:3000',
				BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
				SYSCRAFT_DEV_MANAGED: '1',
				SYSCRAFT_DEV_DATABASE: directory,
			}),
			database: drizzleAdapter(db, { provider: 'pg', schema }),
		});
		const signInRes = await auth.handler(
			new Request('http://localhost:3000/api/auth/sign-in/email', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
				body: JSON.stringify({
					email: 'bob@syscraft.test',
					password: 'initial-password-123!',
				}),
			}),
		);
		expect(signInRes.status).toBe(200);

		// Initially Bob sees zero projects and zero websites.
		expect(await listProjects(bob.id)).toEqual([]);
		expect(await accessibleWebsiteIds(bob.id, 'websites.read')).toEqual([]);
		await expect(
			requirePermission(bob.id, 'websites.manage', { type: 'website', websiteId: siteA1 }),
		).rejects.toMatchObject({ code: 'forbidden' });

		// 4. Assign Bob as Webmaster on Project Alpha and Viewer on Project Beta.
		const assignAlpha = await upsertRoleAssignment(
			{
				userId: bob.id,
				roleId: 'webmaster',
				scopeType: 'project',
				projectId: projectA.id,
			},
			'rbac-admin',
		);
		await upsertRoleAssignment(
			{
				userId: bob.id,
				roleId: 'viewer',
				scopeType: 'project',
				projectId: projectB.id,
			},
			'rbac-admin',
		);

		expect((await listProjects(bob.id)).map((p) => p.id).sort()).toEqual(
			[projectA.id, projectB.id].sort(),
		);
		expect((await listWebsites(bob.id)).map((w) => w.id).sort()).toEqual(
			[siteA1, siteA2, siteB1].sort(),
		);
		expect(
			await hasPermission(bob.id, 'websites.manage', { type: 'website', websiteId: siteA1 }),
		).toBe(true);
		expect(
			await hasPermission(bob.id, 'websites.manage', { type: 'website', websiteId: siteB1 }),
		).toBe(false);
		expect(
			await hasPermission(bob.id, 'websites.read', { type: 'website', websiteId: siteB1 }),
		).toBe(true);

		// Worker operation authorization also respects scoped permissions!
		await assertActorAuthorizedForOperation(bob.id, 'website', siteA1, 'website_start');
		await expect(
			assertActorAuthorizedForOperation(bob.id, 'website', siteB1, 'website_start'),
		).rejects.toMatchObject({ code: 'forbidden' });

		// 5. Override a single site (siteA2) inside Project Alpha with Viewer (downgrade relative to Project Webmaster!).
		const overrideSiteA2 = await upsertRoleAssignment(
			{
				userId: bob.id,
				roleId: 'viewer',
				scopeType: 'website',
				websiteId: siteA2,
			},
			'rbac-admin',
		);
		expect(
			await hasPermission(bob.id, 'websites.manage', { type: 'website', websiteId: siteA1 }),
		).toBe(true);
		expect(
			await hasPermission(bob.id, 'websites.manage', { type: 'website', websiteId: siteA2 }),
		).toBe(false);
		expect(
			await hasPermission(bob.id, 'websites.files', { type: 'website', websiteId: siteA2 }),
		).toBe(false);

		const scopedSiteA2 = await listScopedAssignments(
			{ type: 'website', websiteId: siteA2 },
			'rbac-admin',
		);
		expect(scopedSiteA2.direct).toHaveLength(1);
		expect(scopedSiteA2.inherited).toHaveLength(1);
		expect(scopedSiteA2.inherited[0]?.inheritedFromProject).toBe(true);

		// 6. Custom role CRUD + single-site assignment (without Project Beta access -> site-only elevation!).
		const fileEditor = await createRole(
			{
				slug: 'file-editor',
				name: 'File Editor',
				description: 'Read website and manage files only.',
				permissions: ['websites.read', 'websites.files'],
			},
			'rbac-admin',
		);
		const carol = await createUser(
			{
				name: 'Carol Single Site',
				email: 'carol@syscraft.test',
				password: 'carol-password-123!',
				role: 'member',
			},
			'rbac-admin',
		);
		const carolSiteAssign = await upsertRoleAssignment(
			{
				userId: carol.id,
				roleId: fileEditor.id,
				scopeType: 'website',
				websiteId: siteA2,
			},
			'rbac-admin',
		);
		// Carol can read Project Alpha ONLY as a parent container with only siteA2 visible inside it.
		const carolProjectView = await getProject(projectA.id, carol.id);
		expect(carolProjectView.websites.map((w) => w.id)).toEqual([siteA2]);
		expect(
			await hasPermission(carol.id, 'websites.files', { type: 'website', websiteId: siteA2 }),
		).toBe(true);
		expect(
			await hasPermission(carol.id, 'websites.files', { type: 'website', websiteId: siteA1 }),
		).toBe(false);
		await expect(
			assertActorAuthorizedForOperation(carol.id, 'website', siteA2, 'website_start'),
		).rejects.toMatchObject({ code: 'forbidden' });

		// Role in use cannot be deleted; removing assignment unblocks deletion.
		await expect(deleteRole(fileEditor.id, 'rbac-admin')).rejects.toMatchObject({
			code: 'conflict',
		});
		await updateRole(
			{
				id: fileEditor.id,
				permissions: ['websites.read', 'websites.files', 'websites.staging'],
			},
			'rbac-admin',
		);
		expect(
			await hasPermission(carol.id, 'websites.staging', {
				type: 'website',
				websiteId: siteA2,
			}),
		).toBe(true);
		await deleteRoleAssignment(carolSiteAssign.id, 'rbac-admin');
		await deleteRole(fileEditor.id, 'rbac-admin');

		// Global infrastructure reader + settings manager checks without admin privilege.
		const infraReaderRole = await createRole(
			{
				slug: 'infra-reader',
				name: 'Infrastructure Reader',
				description: 'Read infrastructure telemetry and manage console preferences.',
				permissions: ['infrastructure.read', 'settings.manage'],
			},
			'rbac-admin',
		);
		const eve = await createUser(
			{
				name: 'Eve Operator',
				email: 'eve@syscraft.test',
				password: 'eve-password-123!',
				role: 'infra-reader',
			},
			'rbac-admin',
		);
		await expect(requirePermission(eve.id, 'infrastructure.read')).resolves.toMatchObject({
			id: eve.id,
		});
		await expect(requirePermission(eve.id, 'settings.manage')).resolves.toMatchObject({
			id: eve.id,
		});
		await expect(requirePermission(eve.id, 'infrastructure.manage')).rejects.toMatchObject({
			code: 'forbidden',
		});
		await deleteUser(eve.id, 'rbac-admin');
		await deleteRole(infraReaderRole.id, 'rbac-admin');

		// 7. Anti-escalation: non-admin user-manager cannot create/assign admin or touch Root Admin.
		const userMgrRole = await createRole(
			{
				slug: 'user-manager',
				name: 'User Manager',
				description: 'Can manage non-admin users.',
				permissions: ['users.manage', 'projects.read'],
			},
			'rbac-admin',
		);
		const dave = await createUser(
			{
				name: 'Dave HR',
				email: 'dave@syscraft.test',
				password: 'dave-password-123!',
				role: 'user-manager',
			},
			'rbac-admin',
		);
		await expect(
			createUser(
				{
					name: 'Sneaky Admin',
					email: 'sneaky@syscraft.test',
					password: 'sneaky-password-123!',
					role: 'admin',
				},
				dave.id,
			),
		).rejects.toMatchObject({ code: 'forbidden' });
		await expect(
			updateUser({ id: 'rbac-admin', disabled: true }, dave.id),
		).rejects.toMatchObject({ code: 'forbidden' });
		await expect(
			upsertRoleAssignment(
				{ userId: bob.id, roleId: 'admin', scopeType: 'project', projectId: projectA.id },
				'rbac-admin',
			),
		).rejects.toMatchObject({ code: 'forbidden' });

		// 8. Disabling & password reset revoke active Better Auth sessions immediately.
		expect((await db.select().from(session).where(eq(session.userId, bob.id))).length).toBe(1);
		await resetUserPassword({ id: bob.id, password: 'rotated-password-123!' }, 'rbac-admin');
		expect((await db.select().from(session).where(eq(session.userId, bob.id))).length).toBe(0);

		const bobSummaryBeforeDisable = await getUserAccessSummary(bob.id);
		expect(bobSummaryBeforeDisable?.hasAnyProjectAccess).toBe(true);
		await updateUser({ id: bob.id, disabled: true }, 'rbac-admin');
		expect(await getUserAccessSummary(bob.id)).toBeNull();
		await expect(
			assertActorAuthorizedForOperation(bob.id, 'website', siteA1, 'website_start'),
		).rejects.toMatchObject({ code: 'forbidden' });

		// 9. Last admin guard + cleanup.
		await expect(
			updateUser({ id: 'rbac-admin', disabled: true }, 'rbac-admin'),
		).rejects.toMatchObject({ code: 'conflict' });
		await expect(deleteUser('rbac-admin', 'rbac-admin')).rejects.toMatchObject({
			code: 'conflict',
		});

		await deleteRoleAssignment(overrideSiteA2.id, 'rbac-admin');
		await deleteRoleAssignment(assignAlpha.id, 'rbac-admin');
		await deleteUser(carol.id, 'rbac-admin');
		await deleteUser(dave.id, 'rbac-admin');
		await deleteRole(userMgrRole.id, 'rbac-admin');
		expect((await listUsers('rbac-admin')).map((u) => u.id).sort()).toEqual(
			[bob.id, 'rbac-admin'].sort(),
		);
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 25000);
