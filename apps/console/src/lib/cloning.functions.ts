import { websiteCloneSchema } from '@syscraft/api-contract';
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

export const getCloneTargets = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('website.clone.targets', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.clone', { type: 'website', websiteId: data });
			const site = await (await import('./server/websites')).website(data);
			const [repositories, serverList] = await Promise.all([
				(await import('./server/cloning')).listCloneRepositories(site.serverId),
				(await import('./server/cloning')).listCloneServers(),
			]);
			return {
				repositories,
				servers: serverList,
			};
		}),
	);

export const startWebsiteClone = createServerFn({ method: 'POST' })
	.validator(websiteCloneSchema)
	.handler(({ data }) =>
		runAuthenticated('website.clone', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.clone', {
				type: 'website',
				websiteId: data.sourceWebsiteId,
			});
			return (await import('./server/cloning')).cloneWebsite(data, actor);
		}),
	);
