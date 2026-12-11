import {
	environmentApplySchema,
	environmentUpsertSchema,
	environmentVariableUpsertSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getWebsiteEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('environments.list', async () =>
			(await import('./server/environments')).listWebsiteEnvironments(data),
		),
	);

export const upsertWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentUpsertSchema)
	.handler(({ data }) =>
		run('environments.upsert', async (actor) =>
			(await import('./server/environments')).upsertWebsiteEnvironment(data, actor),
		),
	);

export const upsertEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(environmentVariableUpsertSchema)
	.handler(({ data }) =>
		run('environments.var.upsert', async (actor) =>
			(await import('./server/environments')).upsertEnvironmentVariable(data, actor),
		),
	);

export const deleteEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('environments.var.delete', async (actor) =>
			(await import('./server/environments')).deleteEnvironmentVariable(data, actor),
		),
	);

export const applyWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentApplySchema)
	.handler(({ data }) =>
		run('environments.apply', async (actor) =>
			(await import('./server/environments')).applyWebsiteEnvironment(data, actor),
		),
	);
