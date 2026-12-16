import { maintenancePolicyUpsertSchema, maintenanceRunTriggerSchema } from '@syscraft/api-contract';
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

export const getMaintenanceOverview = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('maintenance.overview', async (actor) =>
		(await import('./server/maintenance')).listMaintenanceOverview(actor),
	),
);

export const getWebsiteMaintenance = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('maintenance.read', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/maintenance')).getWebsiteMaintenance(data);
		}),
	);

export const upsertMaintenancePolicy = createServerFn({ method: 'POST' })
	.validator(maintenancePolicyUpsertSchema)
	.handler(({ data }) =>
		runAuthenticated('maintenance.policy.upsert', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.maintenance', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/maintenance')).upsertMaintenancePolicy(data, actor);
		}),
	);

export const triggerMaintenanceRun = createServerFn({ method: 'POST' })
	.validator(maintenanceRunTriggerSchema)
	.handler(({ data }) =>
		runAuthenticated('maintenance.run', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.maintenance', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/maintenance')).runWebsiteMaintenance(data, actor);
		}),
	);
