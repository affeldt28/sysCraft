import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getGithub = createServerFn({ method: 'GET' }).handler(() =>
	run('github.read', async () => (await import('./server/github')).githubStatus()),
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
		run('github.create', async (actor) =>
			(await import('./server/github')).beginGithub(actor, data.organization),
		),
	);
export const installGithubApp = createServerFn({ method: 'POST' }).handler(() =>
	run('github.install', async (actor) =>
		(await import('./server/github')).installationUrl(actor),
	),
);
export const getGithubRepositories = createServerFn({ method: 'GET' })
	.validator(z.number().int().positive())
	.handler(({ data }) =>
		run('github.repositories', async () =>
			(await import('./server/github')).githubRepositories(data),
		),
	);
