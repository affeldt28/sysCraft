import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAnyPermittedAction, runPermittedAction } from './server-action';

export const getGithub = createServerFn({ method: 'GET' }).handler(() =>
	runAnyPermittedAction(
		'github.read',
		['settings.manage', 'websites.create', 'websites.deployments'],
		async () => (await import('./server/github')).githubStatus(),
	),
);
export const createGithubApp = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			organization: z
				.string()
				.regex(/^[a-zA-Z0-9-]{1,39}$/)
				.optional(),
		}),
	)
	.handler(({ data }) =>
		runPermittedAction('github.create', 'settings.manage', async (actor) =>
			(await import('./server/github')).beginGithub(actor, data.organization),
		),
	);
export const installGithubApp = createServerFn({ method: 'POST' }).handler(() =>
	runPermittedAction('github.install', 'settings.manage', async (actor) =>
		(await import('./server/github')).installationUrl(actor),
	),
);
export const getGithubRepositories = createServerFn({ method: 'GET' })
	.validator(z.number().int().positive())
	.handler(({ data }) =>
		runAnyPermittedAction(
			'github.repositories',
			['settings.manage', 'websites.create', 'websites.deployments'],
			async () => (await import('./server/github')).githubRepositories(data),
		),
	);
