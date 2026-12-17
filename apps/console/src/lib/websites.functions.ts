import {
	bulkPhpUpdateSchema,
	websiteCommandSchema,
	websiteCreateSchema,
	websiteHostnameSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction, runPermittedAction } from './server-action';

export const getWebsites = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('websites.list', async (actor) =>
		(await import('./server/websites')).listWebsites(actor),
	),
);
export const getWebsite = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'website.read',
			'websites.read',
			async (_actor, requestId) =>
				(await import('./server/websites')).refreshWebsite(data, requestId),
			{ type: 'website', websiteId: data },
		),
	);
export const addWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCreateSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'website.create',
			'websites.create',
			async (actor) => (await import('./server/websites')).createWebsite(data, actor),
			data.projectId ? { type: 'project', projectId: data.projectId } : undefined,
		),
	);
export const mutateWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCommandSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'website.command',
			data.command === 'delete' ? 'websites.delete' : 'websites.manage',
			async (actor) => (await import('./server/websites')).commandWebsite(data, actor),
			{ type: 'website', websiteId: data.id },
		),
	);

export const inspectWebsiteDns = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		runPermittedAction(
			'website.domain.inspect',
			'websites.read',
			async () =>
				(await import('./server/websites')).inspectWebsiteDomain(
					data.websiteId,
					data.hostname,
				),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const getWebsiteRouting = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'website.routing.read',
			'websites.read',
			async (_actor, requestId) =>
				(await import('./server/websites')).websiteRouting(data, requestId),
			{ type: 'website', websiteId: data },
		),
	);

export const inspectWebsiteTls = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		runPermittedAction(
			'website.certificate.inspect',
			'websites.read',
			async (_actor, requestId) =>
				(await import('./server/websites')).inspectWebsiteCertificate(
					data.websiteId,
					data.hostname,
					requestId,
				),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const updateWebsitePhpVersions = createServerFn({ method: 'POST' })
	.validator(bulkPhpUpdateSchema)
	.handler(({ data }) =>
		runAuthAction('website.php.bulk_update', async (actor) => {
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
