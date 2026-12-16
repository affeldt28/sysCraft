import {
	websiteFileMutationSchema,
	websiteFilesListInputSchema,
	websiteFilesReadInputSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';

async function runAuthenticated<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

export const getWebsiteFiles = createServerFn({ method: 'GET' })
	.validator(websiteFilesListInputSchema)
	.handler(({ data }) =>
		runAuthenticated('website.files.list', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.files', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/website-files')).listWebsiteFiles(
				data.websiteId,
				data.path,
				requestId,
			);
		}),
	);

export const readWebsiteFile = createServerFn({ method: 'GET' })
	.validator(websiteFilesReadInputSchema)
	.handler(({ data }) =>
		runAuthenticated('website.files.read', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.files', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/website-files')).readWebsiteFile(data, requestId);
		}),
	);

export const mutateWebsiteFile = createServerFn({ method: 'POST' })
	.validator(websiteFileMutationSchema)
	.handler(({ data }) =>
		runAuthenticated('website.files.mutate', async (actor, requestId) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.files', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/website-files')).mutateWebsiteFile(
				data,
				actor,
				requestId,
			);
		}),
	);
