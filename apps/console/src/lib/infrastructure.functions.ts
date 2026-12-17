import {
	operationInputSchema,
	phpVersionSchema,
	websiteHostnameSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

const id = z.uuid();
const containerInput = z
	.object({ serverId: id, id: z.string().regex(/^[a-fA-F0-9]{12,64}$/) })
	.strict();
async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

async function runAuthenticated<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

export const getInfrastructure = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('infrastructure.overview', async (actor, requestId) => {
		const { hasPermission, accessibleProjectIds, accessibleWebsiteIds } = await import(
			'./server/rbac'
		);
		if (await hasPermission(actor, 'infrastructure.read')) {
			return (await import('./server/infrastructure')).overview(requestId);
		}
		const [pids, wids] = await Promise.all([
			accessibleProjectIds(actor, 'projects.read'),
			accessibleWebsiteIds(actor, 'websites.read'),
		]);
		const allowed =
			(await hasPermission(actor, 'websites.create')) ||
			(await hasPermission(actor, 'projects.manage')) ||
			(await hasPermission(actor, 'websites.clone')) ||
			(await hasPermission(actor, 'databases.read')) ||
			pids === 'all' ||
			pids.length > 0 ||
			wids === 'all' ||
			wids.length > 0;
		if (!allowed) {
			const { ControlError } = await import('./server/errors');
			throw new ControlError('forbidden');
		}
		return (await import('./server/infrastructure')).scopedOverview();
	}),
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
	runAuthenticated('settings.read', async (actor) => {
		const { hasPermission } = await import('./server/rbac');
		const includeEndpoints =
			(await hasPermission(actor, 'infrastructure.manage')) ||
			(await hasPermission(actor, 'settings.manage'));
		return (await import('./server/infrastructure')).preferences(includeEndpoints);
	}),
);
const defaultDomainSchema = z.union([z.literal(''), websiteHostnameSchema]);

export const updatePreferences = createServerFn({ method: 'POST' })
	.validator(
		z
			.object({
				appName: z.string().trim().min(1).max(80).optional(),
				defaultPhpVersion: phpVersionSchema.optional(),
				defaultDomain: z.string().trim().pipe(defaultDomainSchema).optional(),
			})
			.strict(),
	)
	.handler(({ data }) =>
		runAuthenticated('settings.update', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'settings.manage');
			return (await import('./server/infrastructure')).saveSettings(data, actor);
		}),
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
		runAuthenticated('docker.operations.read', async (actor) =>
			(await import('./server/operations')).history(data.serverId, actor),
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
			const { inventorySchema } = await import('@syscraft/api-contract');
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

export const addPhpVersion = createServerFn({ method: 'POST' })
	.validator(phpVersionSchema)
	.handler(({ data }) =>
		run('php.version.register', async (actor) =>
			(await import('./server/php-versions')).registerPhpVersion(data, actor),
		),
	);

export const removePhpVersion = createServerFn({ method: 'POST' })
	.validator(phpVersionSchema)
	.handler(({ data }) =>
		run('php.version.unregister', async (actor) =>
			(await import('./server/php-versions')).unregisterPhpVersion(data, actor),
		),
	);

export const getPhpReleaseStatus = createServerFn({ method: 'GET' }).handler(() =>
	run('php.releases.read', async () =>
		(await import('./server/php-versions')).getPhpReleaseStatus(),
	),
);
