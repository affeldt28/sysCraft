import { projectCreateSchema, projectUpdateSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction } from './server-action';

export const getProjects = createServerFn({ method: 'GET' }).handler(() =>
	runAuthAction('projects.list', async (actor) =>
		(await import('./server/projects')).listProjects(actor),
	),
);

export const getProject = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthAction('project.read', async (actor) =>
			(await import('./server/projects')).getProject(data, actor),
		),
	);

export const createProject = createServerFn({ method: 'POST' })
	.validator(projectCreateSchema)
	.handler(({ data }) =>
		runAuthAction('project.create', async (actor) =>
			(await import('./server/projects')).createProject(data, actor),
		),
	);

export const updateProject = createServerFn({ method: 'POST' })
	.validator(projectUpdateSchema)
	.handler(({ data }) =>
		runAuthAction('project.update', async (actor) =>
			(await import('./server/projects')).updateProject(data, actor),
		),
	);

export const deleteProject = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthAction('project.delete', async (actor) =>
			(await import('./server/projects')).deleteProject(data, actor),
		),
	);
