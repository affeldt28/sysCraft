import {
	environmentApplySchema,
	environmentUpsertSchema,
	environmentVariableUpsertSchema,
} from '@syscraft/api-contract';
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

async function resolveWebsiteIdFromEnvironment(environmentId: string): Promise<string> {
	const { eq } = await import('drizzle-orm');
	const { database } = await import('./server/db');
	const { websiteEnvironments } = await import('./server/db/schema');
	const { ControlError } = await import('./server/errors');
	const [env] = await database()
		.db.select({ websiteId: websiteEnvironments.websiteId })
		.from(websiteEnvironments)
		.where(eq(websiteEnvironments.id, environmentId))
		.limit(1);
	if (!env) throw new ControlError('not_found');
	return env.websiteId;
}

async function resolveWebsiteIdFromVariable(variableId: string): Promise<string> {
	const { eq } = await import('drizzle-orm');
	const { database } = await import('./server/db');
	const { websiteEnvironments, websiteEnvironmentVariables } = await import('./server/db/schema');
	const { ControlError } = await import('./server/errors');
	const [row] = await database()
		.db.select({ websiteId: websiteEnvironments.websiteId })
		.from(websiteEnvironmentVariables)
		.innerJoin(
			websiteEnvironments,
			eq(websiteEnvironments.id, websiteEnvironmentVariables.environmentId),
		)
		.where(eq(websiteEnvironmentVariables.id, variableId))
		.limit(1);
	if (!row) throw new ControlError('not_found');
	return row.websiteId;
}

export const getWebsiteEnvironments = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('environments.list', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.read', { type: 'website', websiteId: data });
			return (await import('./server/environments')).listWebsiteEnvironments(data);
		}),
	);

export const upsertWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentUpsertSchema)
	.handler(({ data }) =>
		runAuthenticated('environments.upsert', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId: data.websiteId,
			});
			return (await import('./server/environments')).upsertWebsiteEnvironment(data, actor);
		}),
	);

export const upsertEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(environmentVariableUpsertSchema)
	.handler(({ data }) =>
		runAuthenticated('environments.var.upsert', async (actor) => {
			const websiteId = await resolveWebsiteIdFromEnvironment(data.environmentId);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return (await import('./server/environments')).upsertEnvironmentVariable(data, actor);
		}),
	);

export const deleteEnvironmentVariable = createServerFn({ method: 'POST' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runAuthenticated('environments.var.delete', async (actor) => {
			const websiteId = await resolveWebsiteIdFromVariable(data);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return (await import('./server/environments')).deleteEnvironmentVariable(data, actor);
		}),
	);

export const applyWebsiteEnvironment = createServerFn({ method: 'POST' })
	.validator(environmentApplySchema)
	.handler(({ data }) =>
		runAuthenticated('environments.apply', async (actor) => {
			const websiteId = await resolveWebsiteIdFromEnvironment(data.environmentId);
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'websites.environments', {
				type: 'website',
				websiteId,
			});
			return (await import('./server/environments')).applyWebsiteEnvironment(data, actor);
		}),
	);
