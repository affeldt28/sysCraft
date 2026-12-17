import { packageJobRequestSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runPermittedAction } from './server-action';

export const packageJobRequest = packageJobRequestSchema;

export const getPackageJobs = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('packages.list', 'infrastructure.read', async () =>
		(await import('./server/host-packages')).listPackageJobs(),
	),
);
export const getHostPackages = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction('packages.inventory', 'infrastructure.read', async (_actor, requestId) =>
			(await import('./server/host-packages')).inventory(data, requestId),
		),
	);
export const queuePackageJobs = createServerFn({ method: 'POST' })
	.validator(packageJobRequestSchema)
	.handler(({ data }) =>
		runPermittedAction('packages.queue', 'infrastructure.manage', async (actor) =>
			(await import('./server/host-packages')).queueJobs(data, actor),
		),
	);
export const cancelPackageJob = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction('packages.cancel', 'infrastructure.manage', async (actor) =>
			(await import('./server/host-packages')).cancelJob(data, actor),
		),
	);
