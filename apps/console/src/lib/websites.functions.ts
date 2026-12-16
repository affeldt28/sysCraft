import {
	bulkPhpUpdateSchema,
	websiteCommandSchema,
	websiteCreateSchema,
	websiteHostnameSchema,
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

export const getWebsites = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('websites.list', async (actor) =>
		(await import('./server/websites')).listWebsites(actor),
	),
);
export const getWebsite = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('website.read', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/websites')).refreshWebsite(data, requestId);
		}),
	);
export const addWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('website.create', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(
				actor,
				'websites.create',
				data.projectId ? { type: 'project', projectId: data.projectId } : undefined,
			);
			return (await import('./server/websites')).createWebsite(data, actor);
		}),
	);
export const mutateWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCommandSchema)
	.handler(({ data }) =>
		runAuthenticated('website.command', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(
				actor,
				data.command === 'delete' ? 'websites.delete' : 'websites.manage',
				{ type: 'website', websiteId: data.id },
			);
			return (await import('./server/websites')).commandWebsite(data, actor);
		}),
	);

export const inspectWebsiteDns = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		runAuthenticated('website.domain.inspect', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/websites')).inspectWebsiteDomain(
				data.websiteId,
				data.hostname,
			);
		}),
	);

export const getWebsiteRouting = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('website.routing.read', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/websites')).websiteRouting(data, requestId);
		}),
	);

export const inspectWebsiteTls = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		runAuthenticated('website.certificate.inspect', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/websites')).inspectWebsiteCertificate(
				data.websiteId,
				data.hostname,
				requestId,
			);
		}),
	);

export const updateWebsitePhpVersions = createServerFn({ method: 'POST' })
	.validator(bulkPhpUpdateSchema)
	.handler(({ data }) =>
		runAuthenticated('website.php.bulk_update', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			if (data.websiteIds?.length) {
				await Promise.all(
					data.websiteIds.map((websiteId) =>
						requirePermission(actor, 'websites.manage', {
							type: 'website',
							websiteId,
						}),
					),
				);
			} else {
				await requirePermission(actor, 'websites.manage');
			}
			return (await import('./server/websites')).bulkUpdatePhpVersions(data, actor);
		}),
	);
