import { z } from 'zod';

export const PERMISSIONS = [
	'websites.read',
	'websites.create',
	'websites.manage',
	'websites.delete',
	'websites.files',
	'websites.staging',
	'websites.clone',
	'websites.deployments',
	'websites.environments',
	'websites.maintenance',
	'projects.read',
	'projects.manage',
	'databases.read',
	'databases.manage',
	'backups.read',
	'backups.manage',
	'infrastructure.read',
	'infrastructure.manage',
	'settings.manage',
	'users.manage',
] as const;

export const permissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof permissionSchema>;

export type PermissionGroup =
	| 'Websites'
	| 'Projects'
	| 'Databases & Backups'
	| 'Infrastructure & Security'
	| 'Administration';

export interface PermissionMetadata {
	permission: Permission;
	group: PermissionGroup;
	label: string;
	description: string;
}

export const PERMISSION_CATALOG: PermissionMetadata[] = [
	{
		permission: 'websites.read',
		group: 'Websites',
		label: 'View websites',
		description: 'View assigned websites, runtime status, domains, and logs.',
	},
	{
		permission: 'websites.create',
		group: 'Websites',
		label: 'Create websites',
		description: 'Provision new websites inside permitted servers or projects.',
	},
	{
		permission: 'websites.manage',
		group: 'Websites',
		label: 'Manage websites',
		description: 'Start, stop, restart, inspect TLS/DNS, and update website runtime settings.',
	},
	{
		permission: 'websites.delete',
		group: 'Websites',
		label: 'Delete websites',
		description: 'Remove websites and optionally purge persistent website data.',
	},
	{
		permission: 'websites.files',
		group: 'Websites',
		label: 'Manage files',
		description: 'Browse, upload, edit, rename, and delete website storage files.',
	},
	{
		permission: 'websites.staging',
		group: 'Websites',
		label: 'Manage staging',
		description: 'Create, sync, protect, and promote WordPress staging environments.',
	},
	{
		permission: 'websites.clone',
		group: 'Websites',
		label: 'Clone websites',
		description: 'Duplicate websites onto permitted servers and hostnames.',
	},
	{
		permission: 'websites.deployments',
		group: 'Websites',
		label: 'Git deployments',
		description: 'Trigger Git builds and roll back deployments.',
	},
	{
		permission: 'websites.environments',
		group: 'Websites',
		label: 'Environments & variables',
		description: 'Configure application environments and encrypted runtime variables.',
	},
	{
		permission: 'websites.maintenance',
		group: 'Websites',
		label: 'Scheduled maintenance',
		description: 'Configure and run WordPress core, plugin, and theme update policies.',
	},
	{
		permission: 'projects.read',
		group: 'Projects',
		label: 'View projects',
		description: 'View project subscriptions and their member websites.',
	},
	{
		permission: 'projects.manage',
		group: 'Projects',
		label: 'Manage projects',
		description: 'Create, edit, suspend, and delete hosting projects.',
	},
	{
		permission: 'databases.read',
		group: 'Databases & Backups',
		label: 'View databases',
		description: 'View hosting database instances and managed databases.',
	},
	{
		permission: 'databases.manage',
		group: 'Databases & Backups',
		label: 'Manage databases',
		description: 'Deploy database instances, create databases, users, and grants.',
	},
	{
		permission: 'backups.read',
		group: 'Databases & Backups',
		label: 'View backups',
		description: 'View backup repositories, policies, runs, and snapshots.',
	},
	{
		permission: 'backups.manage',
		group: 'Databases & Backups',
		label: 'Manage backups',
		description: 'Configure backup policies, create backups, and restore snapshots.',
	},
	{
		permission: 'infrastructure.read',
		group: 'Infrastructure & Security',
		label: 'View infrastructure',
		description: 'View servers, containers, reverse proxy, security, and audit activity.',
	},
	{
		permission: 'infrastructure.manage',
		group: 'Infrastructure & Security',
		label: 'Manage infrastructure',
		description: 'Control Docker resources, servers, fleet updates, proxy, and CrowdSec.',
	},
	{
		permission: 'settings.manage',
		group: 'Administration',
		label: 'Application settings',
		description: 'Modify global control-plane preferences and GitHub App integration.',
	},
	{
		permission: 'users.manage',
		group: 'Administration',
		label: 'Users & roles',
		description: 'Create users, manage custom roles, and assign project or site access.',
	},
];

export interface SystemRoleDefinition {
	id: string;
	slug: string;
	name: string;
	description: string;
	permissions: readonly Permission[];
}

export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
	{
		id: 'admin',
		slug: 'admin',
		name: 'Administrator',
		description: 'Unrestricted access across all servers, projects, websites, and settings.',
		permissions: PERMISSIONS,
	},
	{
		id: 'webmaster',
		slug: 'webmaster',
		name: 'Webmaster',
		description:
			'Full day-to-day website hosting control: deploy, manage, stage, clone, files, environments, maintenance, and read databases/backups.',
		permissions: [
			'projects.read',
			'websites.read',
			'websites.create',
			'websites.manage',
			'websites.files',
			'websites.staging',
			'websites.clone',
			'websites.deployments',
			'websites.environments',
			'websites.maintenance',
			'databases.read',
			'backups.read',
		],
	},
	{
		id: 'developer',
		slug: 'developer',
		name: 'Developer',
		description:
			'Deploy code, manage files, staging, and environments without cloning or maintenance administration.',
		permissions: [
			'projects.read',
			'websites.read',
			'websites.manage',
			'websites.files',
			'websites.staging',
			'websites.deployments',
			'websites.environments',
		],
	},
	{
		id: 'viewer',
		slug: 'viewer',
		name: 'Viewer',
		description:
			'Read-only visibility across assigned projects, websites, databases, and backups.',
		permissions: ['projects.read', 'websites.read', 'databases.read', 'backups.read'],
	},
	{
		id: 'member',
		slug: 'member',
		name: 'Scoped User',
		description:
			'No global permissions by default. Access is granted per project or per individual website.',
		permissions: [],
	},
];

export const roleSlugSchema = z
	.string()
	.trim()
	.toLowerCase()
	.regex(
		/^[a-z][a-z0-9_-]{1,39}$/,
		'Role slug must start with a letter and contain 2-40 lowercase letters, numbers, hyphens, or underscores.',
	);

export const userCreateSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		email: z.string().trim().toLowerCase().pipe(z.email()),
		password: z.string().min(12).max(128),
		role: roleSlugSchema.default('member'),
	})
	.strict();
export type UserCreate = z.infer<typeof userCreateSchema>;

export const userUpdateSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().trim().min(1).max(100).optional(),
		email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
		role: roleSlugSchema.optional(),
		disabled: z.boolean().optional(),
	})
	.strict();
export type UserUpdate = z.infer<typeof userUpdateSchema>;

export const userPasswordResetSchema = z
	.object({
		id: z.string().min(1),
		password: z.string().min(12).max(128),
	})
	.strict();
export type UserPasswordReset = z.infer<typeof userPasswordResetSchema>;

export const roleCreateSchema = z
	.object({
		slug: roleSlugSchema,
		name: z.string().trim().min(2).max(60),
		description: z.string().trim().max(240).default(''),
		permissions: z.array(permissionSchema),
	})
	.strict();
export type RoleCreate = z.infer<typeof roleCreateSchema>;

export const roleUpdateSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().trim().min(2).max(60).optional(),
		description: z.string().trim().max(240).optional(),
		permissions: z.array(permissionSchema).optional(),
	})
	.strict();
export type RoleUpdate = z.infer<typeof roleUpdateSchema>;

export const roleAssignmentUpsertSchema = z.discriminatedUnion('scopeType', [
	z
		.object({
			userId: z.string().min(1),
			roleId: z.string().min(1),
			scopeType: z.literal('project'),
			projectId: z.uuid(),
		})
		.strict(),
	z
		.object({
			userId: z.string().min(1),
			roleId: z.string().min(1),
			scopeType: z.literal('website'),
			websiteId: z.uuid(),
		})
		.strict(),
]);
export type RoleAssignmentUpsert = z.infer<typeof roleAssignmentUpsertSchema>;

export const roleAssignmentDeleteSchema = z
	.object({
		id: z.uuid(),
	})
	.strict();
export type RoleAssignmentDelete = z.infer<typeof roleAssignmentDeleteSchema>;

export interface PublicRole {
	id: string;
	slug: string;
	name: string;
	description: string;
	isSystem: boolean;
	permissions: Permission[];
	userCount: number;
	assignmentCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface PublicRoleAssignment {
	id: string;
	userId: string;
	userName: string;
	userEmail: string;
	roleId: string;
	roleSlug: string;
	roleName: string;
	scopeType: 'project' | 'website';
	projectId: string | null;
	projectName: string | null;
	websiteId: string | null;
	websiteName: string | null;
	websiteDomain: string | null;
	inheritedFromProject?: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface PublicUserSummary {
	id: string;
	name: string;
	email: string;
	role: string;
	roleName: string;
	disabled: boolean;
	createdAt: string;
	updatedAt: string;
	assignments: PublicRoleAssignment[];
}

export interface ScopedAccessList {
	scopeType: 'project' | 'website';
	targetId: string;
	direct: PublicRoleAssignment[];
	inherited: PublicRoleAssignment[];
}
