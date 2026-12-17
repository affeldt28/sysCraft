import {
	gitCredentialCreateSchema,
	gitDeploymentRollbackSchema,
	gitDeployTriggerSchema,
	gitWebsiteCreateSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
	runAdminAction,
	runAnyPermittedAction,
	runAuthAction,
	runPermittedAction,
} from './server-action';

export const getGitCredentials = createServerFn({ method: 'GET' }).handler(() =>
	runAnyPermittedAction(
		'git.credentials.list',
		['websites.create', 'websites.deployments', 'infrastructure.manage', 'settings.manage'],
		async () => (await import('./server/git-deployments')).listGitCredentials(),
	),
);

export const createGitCredential = createServerFn({ method: 'POST' })
	.validator(gitCredentialCreateSchema)
	.handler(({ data }) =>
		runAdminAction('git.credential.create', async (actor) =>
			(await import('./server/git-deployments')).createGitCredential(data, actor),
		),
	);

export const deleteGitCredential = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAdminAction('git.credential.delete', async (actor) =>
			(await import('./server/git-deployments')).deleteGitCredential(data, actor),
		),
	);

export const getWebsiteDeployments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'git.deployments.list',
			'websites.read',
			async () => (await import('./server/git-deployments')).listWebsiteDeployments(data),
			{ type: 'website', websiteId: data },
		),
	);

export const getAllDeployments = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('git.deployments.all', async (actor) =>
		(await import('./server/git-deployments')).listAllDeployments(actor),
	),
);

export const createGitWebsite = createServerFn({ method: 'POST' })
	.validator(gitWebsiteCreateSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'git.website.create',
			'websites.create',
			async (actor) =>
				(await import('./server/git-deployments')).createGitWebsite(data, actor),
			data.projectId ? { type: 'project', projectId: data.projectId } : undefined,
		),
	);

export const triggerGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeployTriggerSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'git.deploy.trigger',
			'websites.deployments',
			async (actor) =>
				(await import('./server/git-deployments')).triggerGitDeployment(data, actor),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const rollbackGitDeployment = createServerFn({ method: 'POST' })
	.validator(gitDeploymentRollbackSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'git.deploy.rollback',
			'websites.deployments',
			async (actor) =>
				(await import('./server/git-deployments')).rollbackGitDeployment(data, actor),
			{ type: 'website', websiteId: data.websiteId },
		),
	);
