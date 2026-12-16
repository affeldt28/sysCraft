import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

const actionSchema = z.enum(['upgrade', 'security', 'upgrade_package', 'install', 'remove']);
const packageSchema = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9+._-]{0,127}$/)
	.refine((name) => !/(?:[+-]|\.rpm|\.deb)$/.test(name));

export const packageJobRequest = z
	.object({
		action: actionSchema,
		serverId: z.uuid().optional(),
		package: packageSchema.optional(),
		window: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).strict().optional(),
	})
	.strict()
	.superRefine((request, context) => {
		const packageChange =
			request.action === 'install' ||
			request.action === 'remove' ||
			request.action === 'upgrade_package';
		if (packageChange ? !request.serverId || !request.package : request.package !== undefined)
			context.addIssue({
				code: 'custom',
				message: 'Select a server and enter an exact package name.',
			});
	});

async function run<T>(name: string, handler: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(name, handler);
}

export const getPackageJobs = createServerFn({ method: 'GET' }).handler(() =>
	run('packages.list', async () => (await import('./server/host-packages')).listPackageJobs()),
);
export const getHostPackages = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('packages.inventory', async (_actor, requestId) =>
			(await import('./server/host-packages')).inventory(data, requestId),
		),
	);
export const queuePackageJobs = createServerFn({ method: 'POST' })
	.validator(packageJobRequest)
	.handler(({ data }) =>
		run('packages.queue', async (actor) =>
			(await import('./server/host-packages')).queueJobs(data, actor),
		),
	);
export const cancelPackageJob = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('packages.cancel', async (actor) =>
			(await import('./server/host-packages')).cancelJob(data, actor),
		),
	);
