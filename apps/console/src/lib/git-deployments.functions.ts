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

export const getGitCredentials = createServerFn({ method: 'GET' }).handler(() =>
	run('git.credentials.list', async () =>
		(await import('./server/git-deployments')).listGitCredentials(),
	),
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
		run('git.deployments.list', async () =>
			(await import('./server/git-deployments')).listWebsiteDeployments(data),
		),
	);

export const getAllDeployments = createServerFn({ method: 'GET' }).handler(() =>
	run('git.deployments.all', async () =>
		(await import('./server/git-deployments')).listAllDeployments(),
	),
);

export const createGitWebsite = createServerFn({ method: 'POST' })
	.validator(gitWebsiteCreateSchema)
	.handler(({ data }) =>
		run('git.website.create', async (actor) =>
			(await import('./server/git-deployments')).createGitWebsite(data, actor),
		),
	);

export const triggerGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeployTriggerSchema)
	.handler(({ data }) =>
		run('git.deploy.trigger', async (actor) =>
			(await import('./server/git-deployments')).triggerGitDeployment(data, actor),
		),
	);

export const rollbackGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeploymentRollbackSchema)
	.handler(({ data }) =>
		run('git.deploy.rollback', async (actor) =>
			(await import('./server/git-deployments')).rollbackGitDeployment(data, actor),
		),
	);
