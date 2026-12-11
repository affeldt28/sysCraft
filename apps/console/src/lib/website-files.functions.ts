import {
	websiteFileMutationSchema,
	websiteFilesListInputSchema,
	websiteFilesReadInputSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getWebsiteFiles = createServerFn({ method: 'GET' })
	.validator(websiteFilesListInputSchema)
	.handler(({ data }) =>
		run('website.files.list', async (_, requestId) =>
			(await import('./server/website-files')).listWebsiteFiles(
				data.websiteId,
				data.path,
				requestId,
			),
		),
	);

export const readWebsiteFile = createServerFn({ method: 'GET' })
	.validator(websiteFilesReadInputSchema)
	.handler(({ data }) =>
		run('website.files.read', async (_, requestId) =>
			(await import('./server/website-files')).readWebsiteFile(data, requestId),
		),
	);

export const mutateWebsiteFile = createServerFn({ method: 'POST' })
	.validator(websiteFileMutationSchema)
	.handler(({ data }) =>
		run('website.files.mutate', async (actor, requestId) =>
			(await import('./server/website-files')).mutateWebsiteFile(data, actor, requestId),
		),
	);
