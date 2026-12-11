import { projectCreateSchema, projectUpdateSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getProjects = createServerFn({ method: 'GET' }).handler(() =>
	run('projects.list', async () => (await import('./server/projects')).listProjects()),
);

export const getProject = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('project.read', async () => (await import('./server/projects')).getProject(data)),
	);

export const createProject = createServerFn({ method: 'POST' })
	.validator(projectCreateSchema)
	.handler(({ data }) =>
		run('project.create', async (actor) =>
			(await import('./server/projects')).createProject(data, actor),
		),
	);

export const updateProject = createServerFn({ method: 'POST' })
	.validator(projectUpdateSchema)
	.handler(({ data }) =>
		run('project.update', async (actor) =>
			(await import('./server/projects')).updateProject(data, actor),
		),
	);

export const deleteProject = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		run('project.delete', async (actor) =>
			(await import('./server/projects')).deleteProject(data, actor),
		),
	);
