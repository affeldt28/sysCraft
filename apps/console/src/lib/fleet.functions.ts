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

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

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
		run('fleet.overview', async () => (await import('./server/fleet')).fleetOverview(data)),
	);

export const createAgentEnrollmentToken = createServerFn({ method: 'POST' })
	.validator(enrollmentTokenCreateSchema)
	.handler(({ data }) =>
		run('agent.enrollment.create', async (actor) =>
			(await import('./server/fleet')).createEnrollmentToken(data, actor),
		),
	);

export const getAgentEnrollmentTokens = createServerFn({ method: 'GET' }).handler(() =>
	run('agent.enrollment.list', async () =>
		(await import('./server/fleet')).listEnrollmentTokens(),
	),
);

export const revokeAgentEnrollmentToken = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('agent.enrollment.revoke', async (actor) =>
			(await import('./server/fleet')).revokeEnrollmentToken(data, actor),
		),
	);

export const getServerCredentialStatus = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('agent.credential.read', async () =>
			(await import('./server/fleet')).getAgentCredentialStatus(data),
		),
	);

export const rotateServerCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('agent.credential.rotate', async (actor) =>
			(await import('./server/fleet')).rotateAgentCredential(data, actor),
		),
	);

export const revokeServerCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('agent.credential.revoke', async (actor) =>
			(await import('./server/fleet')).revokeAgentCredential(data, actor),
		),
	);

export const getServerGroups = createServerFn({ method: 'GET' }).handler(() =>
	run('server_group.list', async () => (await import('./server/fleet')).listServerGroups()),
);

export const createServerGroup = createServerFn({ method: 'POST' })
	.validator(serverGroupCreateSchema)
	.handler(({ data }) =>
		run('server_group.create', async (actor) =>
			(await import('./server/fleet')).createServerGroup(data, actor),
		),
	);

export const renameServerGroup = createServerFn({ method: 'POST' })
	.validator(serverGroupRenameSchema)
	.handler(({ data }) =>
		run('server_group.rename', async (actor) =>
			(await import('./server/fleet')).renameServerGroup(data, actor),
		),
	);

export const deleteServerGroup = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('server_group.delete', async (actor) =>
			(await import('./server/fleet')).deleteServerGroup(data, actor),
		),
	);

export const assignServerGroupMember = createServerFn({ method: 'POST' })
	.validator(z.object({ groupId: z.uuid(), serverId: z.uuid() }).strict())
	.handler(({ data }) =>
		run('server_group.assign', async (actor) =>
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
		run('server_group.remove', async (actor) =>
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
		run('server.labels.update', async (actor) =>
			(await import('./server/fleet')).setServerLabels(data.serverId, data.labels, actor),
		),
	);

export const evaluateWorkloadPlacement = createServerFn({ method: 'POST' })
	.validator(placementRequestSchema)
	.handler(({ data }) =>
		run('placement.evaluate', async () =>
			(await import('./server/fleet')).evaluatePlacement(data),
		),
	);

export const reserveWorkloadPlacement = createServerFn({ method: 'POST' })
	.validator(placementRequestSchema)
	.handler(({ data }) =>
		run('placement.reserve', async (actor) =>
			(await import('./server/fleet')).reservePlacement(data, actor),
		),
	);

export const getFleetOperations = createServerFn({ method: 'GET' }).handler(() =>
	run('fleet.operations.list', async () =>
		(await import('./server/fleet')).listFleetOperations(),
	),
);

export const runFleetOperation = createServerFn({ method: 'POST' })
	.validator(fleetOperationCreateSchema)
	.handler(({ data }) =>
		run('fleet.operation.run', async (actor, requestId) => {
			const fleet = await import('./server/fleet');
			const created = await fleet.createFleetOperation(data, actor);
			return fleet.executeFleetOperation(created.id, actor, requestId);
		}),
	);

export const cancelFleetOperationAction = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('fleet.operation.cancel', async (actor) =>
			(await import('./server/fleet')).cancelFleetOperation(data, actor),
		),
	);
