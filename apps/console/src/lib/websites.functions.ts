import {
	bulkPhpUpdateSchema,
	websiteCommandSchema,
	websiteCreateSchema,
	websiteHostnameSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getWebsites = createServerFn({ method: 'GET' }).handler(() =>
	run('websites.list', async () => (await import('./server/websites')).listWebsites()),
);
export const getWebsite = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('website.read', async (_, requestId) =>
			(await import('./server/websites')).refreshWebsite(data, requestId),
		),
	);
export const addWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCreateSchema)
	.handler(({ data }) =>
		run('website.create', async (actor) =>
			(await import('./server/websites')).createWebsite(data, actor),
		),
	);
export const mutateWebsite = createServerFn({ method: 'POST' })
	.validator(websiteCommandSchema)
	.handler(({ data }) =>
		run('website.command', async (actor) =>
			(await import('./server/websites')).commandWebsite(data, actor),
		),
	);

export const inspectWebsiteDns = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		run('website.domain.inspect', async () =>
			(await import('./server/websites')).inspectWebsiteDomain(data.websiteId, data.hostname),
		),
	);

export const getWebsiteRouting = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('website.routing.read', async (_, requestId) =>
			(await import('./server/websites')).websiteRouting(data, requestId),
		),
	);

export const inspectWebsiteTls = createServerFn({ method: 'POST' })
	.validator(z.object({ websiteId: z.uuid(), hostname: websiteHostnameSchema }).strict())
	.handler(({ data }) =>
		run('website.certificate.inspect', async (_, requestId) =>
			(await import('./server/websites')).inspectWebsiteCertificate(
				data.websiteId,
				data.hostname,
				requestId,
			),
		),
	);

export const updateWebsitePhpVersions = createServerFn({ method: 'POST' })
	.validator(bulkPhpUpdateSchema)
	.handler(({ data }) =>
		run('website.php.bulk_update', async (actor) =>
			(await import('./server/websites')).bulkUpdatePhpVersions(data, actor),
		),
	);
