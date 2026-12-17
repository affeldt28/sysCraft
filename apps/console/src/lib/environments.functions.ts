import {
	environmentApplySchema,
	environmentUpsertSchema,
	environmentVariableUpsertSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAuthAction, runPermittedAction } from './server-action';

export const getWebsiteEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'environments.list',
			'websites.read',
			async () => (await import('./server/environments')).listWebsiteEnvironments(data),
			{ type: 'website', websiteId: data },
		),
	);

export const upsertWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentUpsertSchema)
	.handler(({ data }) =>
		runPermittedAction(
			'environments.upsert',
			'websites.environments',
			async (actor) =>
				(await import('./server/environments')).upsertWebsiteEnvironment(data, actor),
			{ type: 'website', websiteId: data.websiteId },
		),
	);

export const upsertEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(environmentVariableUpsertSchema)
	.handler(({ data }) =>
		runAuthAction('environments.var.upsert', async (actor) => {
			const environments = await import('./server/environments');
			const websiteId = await environments.resolveWebsiteIdFromEnvironment(
				data.environmentId,
			);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return environments.upsertEnvironmentVariable(data, actor);
		}),
	);

export const deleteEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthAction('environments.var.delete', async (actor) => {
			const environments = await import('./server/environments');
			const websiteId = await environments.resolveWebsiteIdFromVariable(data);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return environments.deleteEnvironmentVariable(data, actor);
		}),
	);

export const applyWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentApplySchema)
	.handler(({ data }) =>
		runAuthAction('environments.apply', async (actor) => {
			const environments = await import('./server/environments');
			const websiteId = await environments.resolveWebsiteIdFromEnvironment(
				data.environmentId,
			);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return environments.applyWebsiteEnvironment(data, actor);
		}),
	);
