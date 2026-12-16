import { projectCreateSchema, projectUpdateSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function runAuthenticated<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

export const getProjects = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('projects.list', async (actor) =>
		(await import('./server/projects')).listProjects(actor),
	),
);

export const getProject = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('project.read', async (actor) =>
			(await import('./server/projects')).getProject(data, actor),
		),
	);

export const createProject = createServerFn({ method: 'POST' })
	.validator(projectCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('project.create', async (actor) =>
			(await import('./server/projects')).createProject(data, actor),
		),
	);

export const updateProject = createServerFn({ method: 'POST' })
	.validator(projectUpdateSchema)
	.handler(({ data }) =>
		runAuthenticated('project.update', async (actor) =>
			(await import('./server/projects')).updateProject(data, actor),
		),
	);

export const deleteProject = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('project.delete', async (actor) =>
			(await import('./server/projects')).deleteProject(data, actor),
		),
	);
