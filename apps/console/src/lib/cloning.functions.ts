import { websiteCloneSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getCloneTargets = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('website.clone.targets', async () => {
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
		run('website.clone', async (actor) =>
			(await import('./server/cloning')).cloneWebsite(data, actor),
		),
	);
