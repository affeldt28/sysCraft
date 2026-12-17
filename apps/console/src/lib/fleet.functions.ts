import {
	enrollmentTokenCreateSchema,
	fleetOperationCreateSchema,
	placementRequestSchema,
	serverGroupCreateSchema,
	serverGroupRenameSchema,
	serverLabelsSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAdminAction, runPermittedAction } from './server-action';

export const getFleetOverview = createServerFn({ method: 'GET' })
	.validator(
		z
			.object({
				groupId: z.uuid().optional(),
				labelKey: z.string().max(64).optional(),
				labelValue: z.string().max(64).optional(),
			})
			.strict()
			.optional(),
	)
	.handler(({ data }) =>
		runPermittedAction('fleet.overview', 'infrastructure.read', async () =>
			(await import('./server/fleet')).fleetOverview(data),
		),
	);

export const createAgentEnrollmentToken = createServerFn({ method: 'POST' })
	.validator(enrollmentTokenCreateSchema)
	.handler(({ data }) =>
		runAdminAction('agent.enrollment.create', async (actor) =>
			(await import('./server/fleet')).createEnrollmentToken(data, actor),
		),
	);

export const getAgentEnrollmentTokens = createServerFn({ method: 'GET' }).handler(() =>
	runAdminAction('agent.enrollment.list', async () =>
		(await import('./server/fleet')).listEnrollmentTokens(),
	),
);

export const revokeAgentEnrollmentToken = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAdminAction('agent.enrollment.revoke', async (actor) =>
			(await import('./server/fleet')).revokeEnrollmentToken(data, actor),
		),
	);

export const getServerCredentialStatus = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAdminAction('agent.credential.read', async () =>
			(await import('./server/fleet')).getAgentCredentialStatus(data),
		),
	);

export const rotateServerCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAdminAction('agent.credential.rotate', async (actor) =>
			(await import('./server/fleet')).rotateAgentCredential(data, actor),
		),
	);

export const revokeServerCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAdminAction('agent.credential.revoke', async (actor) =>
			(await import('./server/fleet')).revokeAgentCredential(data, actor),
		),
	);

export const getServerGroups = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('server_group.list', 'infrastructure.read', async () =>
		(await import('./server/fleet')).listServerGroups(),
	),
);

export const createServerGroup = createServerFn({ method: 'POST' })
	.validator(serverGroupCreateSchema)
	.handler(({ data }) =>
		runPermittedAction('server_group.create', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).createServerGroup(data, actor),
		),
	);

export const renameServerGroup = createServerFn({ method: 'POST' })
	.validator(serverGroupRenameSchema)
	.handler(({ data }) =>
		runPermittedAction('server_group.rename', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).renameServerGroup(data, actor),
		),
	);

export const deleteServerGroup = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction('server_group.delete', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).deleteServerGroup(data, actor),
		),
	);

export const assignServerGroupMember = createServerFn({ method: 'POST' })
	.validator(z.object({ groupId: z.uuid(), serverId: z.uuid() }).strict())
	.handler(({ data }) =>
		runPermittedAction('server_group.assign', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).assignServerToGroup(
				data.groupId,
				data.serverId,
				actor,
			),
		),
	);

export const removeServerGroupMember = createServerFn({ method: 'POST' })
	.validator(z.object({ groupId: z.uuid(), serverId: z.uuid() }).strict())
	.handler(({ data }) =>
		runPermittedAction('server_group.remove', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).removeServerFromGroup(
				data.groupId,
				data.serverId,
				actor,
			),
		),
	);

export const updateServerLabels = createServerFn({ method: 'POST' })
	.validator(z.object({ serverId: z.uuid(), labels: serverLabelsSchema }).strict())
	.handler(({ data }) =>
		runPermittedAction('server.labels.update', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).setServerLabels(data.serverId, data.labels, actor),
		),
	);

export const evaluateWorkloadPlacement = createServerFn({ method: 'POST' })
	.validator(placementRequestSchema)
	.handler(({ data }) =>
		runPermittedAction('placement.evaluate', 'infrastructure.read', async () =>
			(await import('./server/fleet')).evaluatePlacement(data),
		),
	);

export const reserveWorkloadPlacement = createServerFn({ method: 'POST' })
	.validator(placementRequestSchema)
	.handler(({ data }) =>
		runPermittedAction('placement.reserve', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).reservePlacement(data, actor),
		),
	);

export const getFleetOperations = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('fleet.operations.list', 'infrastructure.read', async () =>
		(await import('./server/fleet')).listFleetOperations(),
	),
);

export const runFleetOperation = createServerFn({ method: 'POST' })
	.validator(fleetOperationCreateSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'fleet.operation.run',
			'infrastructure.manage',
			async (actor, requestId) => {
				const fleet = await import('./server/fleet');
				const created = await fleet.createFleetOperation(data, actor);
				return fleet.executeFleetOperation(created.id, actor, requestId);
			},
		),
	);

export const cancelFleetOperationAction = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction('fleet.operation.cancel', 'infrastructure.manage', async (actor) =>
			(await import('./server/fleet')).cancelFleetOperation(data, actor),
		),
	);
