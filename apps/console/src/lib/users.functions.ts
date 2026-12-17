import {
	roleAssignmentDeleteSchema,
	roleAssignmentUpsertSchema,
	roleCreateSchema,
	roleUpdateSchema,
	userCreateSchema,
	userPasswordResetSchema,
	userUpdateSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction } from './server-action';

const scopedAccessInputSchema = z.discriminatedUnion('scopeType', [
	z.object({ scopeType: z.literal('project'), targetId: z.uuid() }).strict(),
	z.object({ scopeType: z.literal('website'), targetId: z.uuid() }).strict(),
]);

export const getUsers = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('users.list', async (actor) => (await import('./server/rbac')).listUsers(actor)),
);

export const createUser = createServerFn({ method: 'POST' })
	.validator(userCreateSchema)
	.handler(({ data }) =>
		runAuthAction('user.create', async (actor) =>
			(await import('./server/rbac')).createUser(data, actor),
		),
	);

export const updateUser = createServerFn({ method: 'POST' })
	.validator(userUpdateSchema)
	.handler(({ data }) =>
		runAuthAction('user.update', async (actor) =>
			(await import('./server/rbac')).updateUser(data, actor),
		),
	);

export const resetUserPassword = createServerFn({ method: 'POST' })
	.validator(userPasswordResetSchema)
	.handler(({ data }) =>
		runAuthAction('user.password_reset', async (actor) =>
			(await import('./server/rbac')).resetUserPassword(data, actor),
		),
	);

export const deleteUser = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1) }).strict())
	.handler(({ data }) =>
		runAuthAction('user.delete', async (actor) =>
			(await import('./server/rbac')).deleteUser(data.id, actor),
		),
	);

export const getRoles = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('roles.list', async (actor) => (await import('./server/rbac')).listRoles(actor)),
);

export const createRole = createServerFn({ method: 'POST' })
	.validator(roleCreateSchema)
	.handler(({ data }) =>
		runAuthAction('role.create', async (actor) =>
			(await import('./server/rbac')).createRole(data, actor),
		),
	);

export const updateRole = createServerFn({ method: 'POST' })
	.validator(roleUpdateSchema)
	.handler(({ data }) =>
		runAuthAction('role.update', async (actor) =>
			(await import('./server/rbac')).updateRole(data, actor),
		),
	);

export const deleteRole = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1) }).strict())
	.handler(({ data }) =>
		runAuthAction('role.delete', async (actor) =>
			(await import('./server/rbac')).deleteRole(data.id, actor),
		),
	);

export const upsertRoleAssignment = createServerFn({ method: 'POST' })
	.validator(roleAssignmentUpsertSchema)
	.handler(({ data }) =>
		runAuthAction('role_assignment.upsert', async (actor) =>
			(await import('./server/rbac')).upsertRoleAssignment(data, actor),
		),
	);

export const deleteRoleAssignment = createServerFn({ method: 'POST' })
	.validator(roleAssignmentDeleteSchema)
	.handler(({ data }) =>
		runAuthAction('role_assignment.delete', async (actor) =>
			(await import('./server/rbac')).deleteRoleAssignment(data.id, actor),
		),
	);

export const getScopedAccess = createServerFn({ method: 'GET' })
	.validator(scopedAccessInputSchema)
	.handler(({ data }) =>
		runAuthAction('role_assignment.list', async (actor) =>
			(await import('./server/rbac')).listScopedAssignments(
				data.scopeType === 'project'
					? { type: 'project', projectId: data.targetId }
					: { type: 'website', websiteId: data.targetId },
				actor,
			),
		),
	);
