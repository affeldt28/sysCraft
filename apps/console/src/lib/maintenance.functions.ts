import { maintenancePolicyUpsertSchema, maintenanceRunTriggerSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction, runPermittedAction } from './server-action';

export const getMaintenanceOverview = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('maintenance.overview', async (actor) =>
		(await import('./server/maintenance')).listMaintenanceOverview(actor),
	),
);

export const getWebsiteMaintenance = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'maintenance.read',
			'websites.read',
			async () => (await import('./server/maintenance')).getWebsiteMaintenance(data),
			{ type: 'website', websiteId: data },
		),
	);

export const upsertMaintenancePolicy = createServerFn({ method: 'POST' })
	.validator(maintenancePolicyUpsertSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'maintenance.policy.upsert',
			'websites.maintenance',
			async (actor) =>
				(await import('./server/maintenance')).upsertMaintenancePolicy(data, actor),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const triggerMaintenanceRun = createServerFn({ method: 'POST' })
	.validator(maintenanceRunTriggerSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'maintenance.run',
			'websites.maintenance',
			async (actor) =>
				(await import('./server/maintenance')).runWebsiteMaintenance(data, actor),
			{ type: 'website', websiteId: data.websiteId },
		),
	);
