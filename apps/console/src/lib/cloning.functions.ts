import { websiteCloneSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction, runPermittedAction } from './server-action';

export const getCloneTargets = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'website.clone.targets',
			'websites.clone',
			async () => {
				const site = await (await import('./server/websites')).website(data);
				const [repositories, serverList] = await Promise.all([
					(await import('./server/cloning')).listCloneRepositories(site.serverId),
					(await import('./server/cloning')).listCloneServers(),
				]);
				return {
					repositories,
					servers: serverList,
				};
			},
			{ type: 'website', websiteId: data },
		),
	);

export const startWebsiteClone = createServerFn({ method: 'POST' })
	.validator(websiteCloneSchema)
	.handler(({ data }) =>
		runAuthAction('website.clone', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.clone', {
				type: 'website',
				websiteId: data.sourceWebsiteId,
			});
			await requirePermission(actor, 'websites.create');
			return (await import('./server/cloning')).cloneWebsite(data, actor);
		}),
	);
