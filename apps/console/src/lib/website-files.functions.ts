import {
	websiteFileMutationSchema,
	websiteFilesListInputSchema,
	websiteFilesReadInputSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { runPermittedAction } from './server-action';

export const getWebsiteFiles = createServerFn({ method: 'GET' })
	.validator(websiteFilesListInputSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'website.files.list',
			'websites.files',
			async (_actor, requestId) =>
				(await import('./server/website-files')).listWebsiteFiles(
					data.websiteId,
					data.path,
					requestId,
				),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const readWebsiteFile = createServerFn({ method: 'GET' })
	.validator(websiteFilesReadInputSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'website.files.read',
			'websites.files',
			async (_actor, requestId) =>
				(await import('./server/website-files')).readWebsiteFile(data, requestId),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const mutateWebsiteFile = createServerFn({ method: 'POST' })
	.validator(websiteFileMutationSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'website.files.mutate',
			'websites.files',
			async (actor, requestId) =>
				(await import('./server/website-files')).mutateWebsiteFile(data, actor, requestId),
			{ type: 'website', websiteId: data.websiteId },
		),
	);
