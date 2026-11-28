import { proxyCommandSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';

async function run<T>(name: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(name, fn);
}
export const getProxies = createServerFn({ method: 'GET' }).handler(() =>
	run('proxy.list', async (_, id) => (await import('./server/proxy')).proxies(id)),
);
export const mutateProxy = createServerFn({ method: 'POST' })
	.validator(proxyCommandSchema)
	.handler(({ data }) =>
		run('proxy.command', async (actor) =>
			(await import('./server/proxy')).commandProxy(data, actor),
		),
	);
