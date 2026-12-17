import {
	stagingCreateSchema,
	stagingPromoteSchema,
	stagingSyncSchema,
	stagingUpdateProtectionSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction, runPermittedAction } from './server-action';

export const getStagingEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'staging.list',
			'websites.read',
			async () => (await import('./server/staging')).listStagingEnvironments(data),
			{ type: 'website', websiteId: data },
		),
	);

export const getStagingEnvironmentDetails = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'staging.read',
			'websites.read',
			async () => (await import('./server/staging')).getStagingEnvironment(data),
			{ type: 'website', websiteId: data },
		),
	);

export const createStaging = createServerFn({ method: 'POST' })
	.validator(stagingCreateSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'staging.create',
			'websites.staging',
			async (actor) =>
				(await import('./server/staging')).createStagingEnvironment(data, actor),
			{ type: 'website', websiteId: data.sourceWebsiteId },
		),
	);

export const refreshStaging = createServerFn({ method: 'POST' })
	.validator(stagingSyncSchema)
	.handler(({ data }) =>
		runAuthAction('staging.refresh', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.staging', {
				type: 'website',
				websiteId: data.stagingWebsiteId,
			});
			const site = await (await import('./server/websites')).website(data.stagingWebsiteId);
			if (site.sourceWebsiteId) {
				await requirePermission(actor, 'websites.read', {
					type: 'website',
					websiteId: site.sourceWebsiteId,
				});
			}
			return (await import('./server/staging')).refreshStagingFromProduction(data, actor);
		}),
	);

export const updateStagingAccess = createServerFn({ method: 'POST' })
	.validator(stagingUpdateProtectionSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'staging.protect',
			'websites.staging',
			async (actor) =>
				(await import('./server/staging')).updateStagingProtection(data, actor),
			{ type: 'website', websiteId: data.stagingWebsiteId },
		),
	);

export const promoteStaging = createServerFn({ method: 'POST' })
	.validator(stagingPromoteSchema)
	.handler(({ data }) =>
		runAuthAction('staging.promote', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.staging', {
				type: 'website',
				websiteId: data.stagingWebsiteId,
			});
			const site = await (await import('./server/websites')).website(data.stagingWebsiteId);
			if (site.sourceWebsiteId) {
				await requirePermission(actor, 'websites.staging', {
					type: 'website',
					websiteId: site.sourceWebsiteId,
				});
			}
			return (await import('./server/staging')).promoteStagingToProduction(data, actor);
		}),
	);
