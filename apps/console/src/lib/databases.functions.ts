import {
	databaseInstanceCommandSchema,
	databaseInstanceCreateSchema,
	databaseProvisionSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function runAuthenticated<T>(operation: string, fn: (actor: string) => Promise<T>) {
	return (await import('./server/action')).runAuthenticated(operation, (actor) => fn(actor));
}
export const getDatabaseInstances = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('database_instances.list', async (actor) => {
		const { requireAnyPermission } = await import('./server/rbac');
		await requireAnyPermission(actor, [
			'databases.read',
			'databases.manage',
			'websites.create',
		]);
		return (await import('./server/databases')).listDatabaseInstances();
	}),
);
export const addDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('database_instance.deploy', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'databases.manage');
			return (await import('./server/databases')).createDatabaseInstance(data, actor);
		}),
	);
export const mutateDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCommandSchema)
	.handler(({ data }) =>
		runAuthenticated('database_instance.command', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'databases.manage');
			return (await import('./server/databases')).commandDatabaseInstance(data, actor);
		}),
	);

export const mutateDatabase = createServerFn({ method: 'POST' })
	.validator(databaseProvisionSchema)
	.handler(({ data }) =>
		runAuthenticated('database.provision', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'databases.manage');
			return (await import('./server/databases')).provisionDatabase(data, actor);
		}),
	);

export const revealDatabasePassword = createServerFn({ method: 'POST' })
	.validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(10).max(200) }).strict())
	.handler(({ data }) =>
		runAuthenticated('database.credential_reveal', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'databases.manage');
			return (await import('./server/databases')).revealDatabaseCredential(
				data.userId,
				data.reason,
				actor,
			);
		}),
	);

export const getDatabaseCatalog = createServerFn({ method: 'GET' })
	.validator(z.object({ instanceId: z.uuid(), databaseId: z.uuid().optional() }).strict())
	.handler(({ data }) =>
		runAuthenticated('database.catalog', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'databases.read');
			return (await import('./server/databases')).inspectDatabaseCatalog(
				data.instanceId,
				data.databaseId,
			);
		}),
	);

export const getLegacyWebsiteDatabases = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('database.legacy_read', async (actor) => {
		const { requirePermission } = await import('./server/rbac');
		await requirePermission(actor, 'databases.read');
		return (await import('./server/databases')).legacyWebsiteDatabases();
	}),
);
