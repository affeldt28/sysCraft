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

async function runAuthenticated<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

const scopedAccessInputSchema = z.discriminatedUnion('scopeType', [
	z.object({ scopeType: z.literal('project'), targetId: z.uuid() }).strict(),
	z.object({ scopeType: z.literal('website'), targetId: z.uuid() }).strict(),
]);

export const getUsers = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('users.list', async (actor) =>
		(await import('./server/rbac')).listUsers(actor),
	),
);

export const createUser = createServerFn({ method: 'POST' })
	.validator(userCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('user.create', async (actor) =>
			(await import('./server/rbac')).createUser(data, actor),
		),
	);

export const updateUser = createServerFn({ method: 'POST' })
	.validator(userUpdateSchema)
	.handler(({ data }) =>
		runAuthenticated('user.update', async (actor) =>
			(await import('./server/rbac')).updateUser(data, actor),
		),
	);

export const resetUserPassword = createServerFn({ method: 'POST' })
	.validator(userPasswordResetSchema)
	.handler(({ data }) =>
		runAuthenticated('user.password_reset', async (actor) =>
			(await import('./server/rbac')).resetUserPassword(data, actor),
		),
	);

export const deleteUser = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1) }).strict())
	.handler(({ data }) =>
		runAuthenticated('user.delete', async (actor) =>
			(await import('./server/rbac')).deleteUser(data.id, actor),
		),
	);

export const getRoles = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('roles.list', async (actor) =>
		(await import('./server/rbac')).listRoles(actor),
	),
);

export const createRole = createServerFn({ method: 'POST' })
	.validator(roleCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('role.create', async (actor) =>
			(await import('./server/rbac')).createRole(data, actor),
		),
	);

export const updateRole = createServerFn({ method: 'POST' })
	.validator(roleUpdateSchema)
	.handler(({ data }) =>
		runAuthenticated('role.update', async (actor) =>
			(await import('./server/rbac')).updateRole(data, actor),
		),
	);

export const deleteRole = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().min(1) }).strict())
	.handler(({ data }) =>
		runAuthenticated('role.delete', async (actor) =>
			(await import('./server/rbac')).deleteRole(data.id, actor),
		),
	);

export const upsertRoleAssignment = createServerFn({ method: 'POST' })
	.validator(roleAssignmentUpsertSchema)
	.handler(({ data }) =>
		runAuthenticated('role_assignment.upsert', async (actor) =>
			(await import('./server/rbac')).upsertRoleAssignment(data, actor),
		),
	);

export const deleteRoleAssignment = createServerFn({ method: 'POST' })
	.validator(roleAssignmentDeleteSchema)
	.handler(({ data }) =>
		runAuthenticated('role_assignment.delete', async (actor) =>
			(await import('./server/rbac')).deleteRoleAssignment(data.id, actor),
		),
	);

export const getScopedAccess = createServerFn({ method: 'GET' })
	.validator(scopedAccessInputSchema)
	.handler(({ data }) =>
		runAuthenticated('role_assignment.list', async (actor) =>
			(await import('./server/rbac')).listScopedAssignments(
				data.scopeType === 'project'
					? { type: 'project', projectId: data.targetId }
					: { type: 'website', websiteId: data.targetId },
				actor,
			),
		),
	);
