import { operationInputSchema } from '@ferrix/api-contract';
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start';
import { z } from 'zod';

const id = z.uuid();
const containerInput = z
	.object({ serverId: id, id: z.string().regex(/^[a-fA-F0-9]{12,64}$/) })
	.strict();
export const run = createServerOnlyFn(async function run<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	const { requireAdmin } = await import('./server/authorization');
	const { failure, statuses } = await import('./server/errors');
	const { setResponseHeader, setResponseStatus } = await import('@tanstack/react-start/server');
	const requestId = crypto.randomUUID();
	const started = Date.now();
	setResponseHeader('cache-control', 'no-store');
	setResponseHeader('x-request-id', requestId);
	try {
		const { getRequest } = await import('@tanstack/react-start/server');
		const request = getRequest();
		if (
			request.method === 'POST' &&
			!(await import('./server/request-policy')).sameOriginMutation(
				request.headers,
				process.env.BETTER_AUTH_URL ?? '',
			)
		) {
			const { ControlError } = await import('./server/errors');
			throw new ControlError('forbidden');
		}
		const user = await requireAdmin();
		const data = await fn(user.id, requestId);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: 'success' })}\n`,
		);
		return { data, error: null };
	} catch (error) {
		const result = failure(error, requestId);
		setResponseStatus(statuses[result.error.code]);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: result.error.code })}\n`,
		);
		return { data: null, ...result };
	}
});
export const getInfrastructure = createServerFn({ method: 'GET' }).handler(() =>
	run('infrastructure.overview', async (_, requestId) =>
		(await import('./server/infrastructure')).overview(requestId),
	),
);
export const getLiveServer = createServerFn({ method: 'GET' })
	.validator(id)
	.handler(({ data }) =>
		run('server.read', async (_, requestId) =>
			(await import('./server/infrastructure')).serverDetails(data, requestId),
		),
	);
export const registerServer = createServerFn({ method: 'POST' })
	.validator(z.unknown())
	.handler(({ data }) =>
		run('server.register', async (actor) =>
			(await import('./server/infrastructure')).register(data, actor),
		),
	);
export const getLiveContainer = createServerFn({ method: 'GET' })
	.validator(containerInput)
	.handler(({ data }) =>
		run('container.read', async (_, requestId) =>
			(await import('./server/infrastructure')).containerDetails(
				data.serverId,
				data.id,
				requestId,
			),
		),
	);
export const getLiveLogs = createServerFn({ method: 'POST' })
	.validator(containerInput.extend({ tail: z.number().int().min(1).max(500) }))
	.handler(({ data }) =>
		run('container.logs', async (actor, requestId) =>
			(await import('./server/infrastructure')).containerLogs(
				data.serverId,
				data.id,
				data.tail,
				actor,
				requestId,
			),
		),
	);
export const getPreferences = createServerFn({ method: 'GET' }).handler(() =>
	run('settings.read', async () => (await import('./server/infrastructure')).preferences()),
);
export const updatePreferences = createServerFn({ method: 'POST' })
	.validator(z.object({ appName: z.string().trim().min(1).max(80) }).strict())
	.handler(({ data }) =>
		run('settings.update', async (actor) =>
			(await import('./server/infrastructure')).saveSettings(data, actor),
		),
	);

export const submitDockerOperation = createServerFn({ method: 'POST' })
	.validator(operationInputSchema)
	.handler(({ data }) =>
		run('docker.operation', async (actor) =>
			(await import('./server/operations')).enqueue(data, actor),
		),
	);
export const getDockerOperations = createServerFn({ method: 'GET' })
	.validator(z.object({ serverId: z.uuid().optional() }).strict())
	.handler(({ data }) =>
		run('docker.operations.read', async () =>
			(await import('./server/operations')).history(data.serverId),
		),
	);
export const getDockerOwnership = createServerFn({ method: 'GET' })
	.validator(z.object({ serverId: z.uuid().optional() }).strict())
	.handler(({ data }) =>
		run('docker.ownership.read', async () =>
			(await import('./server/operations')).ownedResources(data.serverId),
		),
	);

export const getDockerInventory = createServerFn({ method: 'GET' })
	.validator(
		z.object({ serverId: z.uuid(), kind: z.enum(['images', 'volumes', 'networks']) }).strict(),
	)
	.handler(({ data }) =>
		run('docker.inventory.read', async (_, requestId) => {
			const host = await (await import('./server/infrastructure')).server(data.serverId);
			const { inventorySchema } = await import('@ferrix/api-contract');
			return (await import('./server/agent')).agentQuery(
				host.endpointRef,
				`/api/v1/docker/${data.kind}`,
				inventorySchema,
				requestId,
			);
		}),
	);

export const reconcileDockerOperation = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('docker.operation.reconcile', async (actor) =>
			(await import('./server/operations')).reconcileOperation(data, actor),
		),
	);
export const cancelDockerOperation = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('docker.operation.cancel', async (actor) =>
			(await import('./server/operations')).cancelOperation(data, actor),
		),
	);
