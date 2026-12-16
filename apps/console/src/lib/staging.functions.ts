import {
	stagingCreateSchema,
	stagingPromoteSchema,
	stagingSyncSchema,
	stagingUpdateProtectionSchema,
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

export const getStagingEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('staging.list', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/staging')).listStagingEnvironments(data);
		}),
	);

export const getStagingEnvironmentDetails = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('staging.read', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/staging')).getStagingEnvironment(data);
		}),
	);

export const createStaging = createServerFn({ method: 'POST' })
	.validator(stagingCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('staging.create', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.staging', {
				type: 'website',
				websiteId: data.sourceWebsiteId,
			});
			return (await import('./server/staging')).createStagingEnvironment(data, actor);
		}),
	);

export const refreshStaging = createServerFn({ method: 'POST' })
	.validator(stagingSyncSchema)
	.handler(({ data }) =>
		runAuthenticated('staging.refresh', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.staging', {
				type: 'website',
				websiteId: data.stagingWebsiteId,
			});
			return (await import('./server/staging')).refreshStagingFromProduction(data, actor);
		}),
	);

export const updateStagingAccess = createServerFn({ method: 'POST' })
	.validator(stagingUpdateProtectionSchema)
	.handler(({ data }) =>
		runAuthenticated('staging.protect', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.staging', {
				type: 'website',
				websiteId: data.stagingWebsiteId,
			});
			return (await import('./server/staging')).updateStagingProtection(data, actor);
		}),
	);

export const promoteStaging = createServerFn({ method: 'POST' })
	.validator(stagingPromoteSchema)
	.handler(({ data }) =>
		runAuthenticated('staging.promote', async (actor) => {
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
