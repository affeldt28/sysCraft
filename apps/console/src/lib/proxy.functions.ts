import { proxyCommandSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { runPermittedAction } from './server-action';

export const getProxies = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('proxy.list', 'infrastructure.read', async (_, id) =>
		(await import('./server/proxy')).proxies(id),
	),
);
export const mutateProxy = createServerFn({ method: 'POST' })
	.validator(proxyCommandSchema)
	.handler(({ data }) =>
		runPermittedAction('proxy.command', 'infrastructure.manage', async (actor) =>
			(await import('./server/proxy')).commandProxy(data, actor),
		),
	);
