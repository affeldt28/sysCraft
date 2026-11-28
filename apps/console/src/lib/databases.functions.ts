import {
	databaseInstanceCommandSchema,
	databaseInstanceCreateSchema,
	databaseProvisionSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}
export const getDatabaseInstances = createServerFn({ method: 'GET' }).handler(() =>
	run('database_instances.list', async () =>
		(await import('./server/databases')).listDatabaseInstances(),
	),
);
export const addDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCreateSchema)
	.handler(({ data }) =>
		run('database_instance.deploy', async (actor) =>
			(await import('./server/databases')).createDatabaseInstance(data, actor),
		),
	);
export const mutateDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCommandSchema)
	.handler(({ data }) =>
		run('database_instance.command', async (actor) =>
			(await import('./server/databases')).commandDatabaseInstance(data, actor),
		),
	);

export const mutateDatabase = createServerFn({ method: 'POST' })
	.validator(databaseProvisionSchema)
	.handler(({ data }) =>
		run('database.provision', async (actor) =>
			(await import('./server/databases')).provisionDatabase(data, actor),
		),
	);

export const revealDatabasePassword = createServerFn({ method: 'POST' })
	.validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(10).max(200) }).strict())
	.handler(({ data }) =>
		run('database.credential_reveal', async (actor) =>
			(await import('./server/databases')).revealDatabaseCredential(
				data.userId,
				data.reason,
				actor,
			),
		),
	);

export const getDatabaseCatalog = createServerFn({ method: 'GET' })
	.validator(z.object({ instanceId: z.uuid(), databaseId: z.uuid().optional() }).strict())
	.handler(({ data }) =>
		run('database.catalog', async () =>
			(await import('./server/databases')).inspectDatabaseCatalog(
				data.instanceId,
				data.databaseId,
			),
		),
	);

export const getLegacyWebsiteDatabases = createServerFn({ method: 'GET' }).handler(() =>
	run('database.legacy_read', async () =>
		(await import('./server/databases')).legacyWebsiteDatabases(),
	),
);
