import {
	gitCredentialCreateSchema,
	gitDeploymentRollbackSchema,
	gitDeployTriggerSchema,
	gitWebsiteCreateSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

async function runAuthenticated<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

export const getGitCredentials = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('git.credentials.list', async (actor) => {
		const { requireAnyPermission } = await import('./server/rbac');
		await requireAnyPermission(actor, [
			'websites.create',
			'websites.deployments',
			'infrastructure.manage',
			'settings.manage',
		]);
		return (await import('./server/git-deployments')).listGitCredentials();
	}),
);

export const createGitCredential = createServerFn({ method: 'POST' })
	.validator(gitCredentialCreateSchema)
	.handler(({ data }) =>
		run('git.credential.create', async (actor) =>
			(await import('./server/git-deployments')).createGitCredential(data, actor),
		),
	);

export const deleteGitCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('git.credential.delete', async (actor) =>
			(await import('./server/git-deployments')).deleteGitCredential(data, actor),
		),
	);

export const getWebsiteDeployments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('git.deployments.list', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/git-deployments')).listWebsiteDeployments(data);
		}),
	);

export const getAllDeployments = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('git.deployments.all', async (actor) =>
		(await import('./server/git-deployments')).listAllDeployments(actor),
	),
);

export const createGitWebsite = createServerFn({ method: 'POST' })
	.validator(gitWebsiteCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('git.website.create', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(
				actor,
				'websites.create',
				data.projectId ? { type: 'project', projectId: data.projectId } : undefined,
			);
			return (await import('./server/git-deployments')).createGitWebsite(data, actor);
		}),
	);

export const triggerGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeployTriggerSchema)
	.handler(({ data }) =>
		runAuthenticated('git.deploy.trigger', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.deployments', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/git-deployments')).triggerGitDeployment(data, actor);
		}),
	);

export const rollbackGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeploymentRollbackSchema)
	.handler(({ data }) =>
		runAuthenticated('git.deploy.rollback', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.deployments', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/git-deployments')).rollbackGitDeployment(data, actor);
		}),
	);
