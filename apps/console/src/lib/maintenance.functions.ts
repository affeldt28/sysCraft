import { maintenancePolicyUpsertSchema, maintenanceRunTriggerSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getMaintenanceOverview = createServerFn({ method: 'GET' }).handler(() =>
	run('maintenance.overview', async () =>
		(await import('./server/maintenance')).listMaintenanceOverview(),
	),
);

export const getWebsiteMaintenance = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('maintenance.read', async () =>
			(await import('./server/maintenance')).getWebsiteMaintenance(data),
		),
	);

export const upsertMaintenancePolicy = createServerFn({ method: 'POST' })
	.validator(maintenancePolicyUpsertSchema)
	.handler(({ data }) =>
		run('maintenance.policy.upsert', async (actor) =>
			(await import('./server/maintenance')).upsertMaintenancePolicy(data, actor),
		),
	);

export const triggerMaintenanceRun = createServerFn({ method: 'POST' })
	.validator(maintenanceRunTriggerSchema)
	.handler(({ data }) =>
		run('maintenance.run', async (actor) =>
			(await import('./server/maintenance')).runWebsiteMaintenance(data, actor),
		),
	);
