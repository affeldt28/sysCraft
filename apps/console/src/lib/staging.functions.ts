import {
	stagingCreateSchema,
	stagingPromoteSchema,
	stagingSyncSchema,
	stagingUpdateProtectionSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getStagingEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('staging.list', async () =>
			(await import('./server/staging')).listStagingEnvironments(data),
		),
	);

export const getStagingEnvironmentDetails = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('staging.read', async () =>
			(await import('./server/staging')).getStagingEnvironment(data),
		),
	);

export const createStaging = createServerFn({ method: 'POST' })
	.validator(stagingCreateSchema)
	.handler(({ data }) =>
		run('staging.create', async (actor) =>
			(await import('./server/staging')).createStagingEnvironment(data, actor),
		),
	);

export const refreshStaging = createServerFn({ method: 'POST' })
	.validator(stagingSyncSchema)
	.handler(({ data }) =>
		run('staging.refresh', async (actor) =>
			(await import('./server/staging')).refreshStagingFromProduction(data, actor),
		),
	);

export const updateStagingAccess = createServerFn({ method: 'POST' })
	.validator(stagingUpdateProtectionSchema)
	.handler(({ data }) =>
		run('staging.protect', async (actor) =>
			(await import('./server/staging')).updateStagingProtection(data, actor),
		),
	);

export const promoteStaging = createServerFn({ method: 'POST' })
	.validator(stagingPromoteSchema)
	.handler(({ data }) =>
		run('staging.promote', async (actor) =>
			(await import('./server/staging')).promoteStagingToProduction(data, actor),
		),
	);
