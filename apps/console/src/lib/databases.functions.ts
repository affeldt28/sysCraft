import {
	databaseInstanceCommandSchema,
	databaseInstanceCreateSchema,
	databaseProvisionSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runAnyPermittedAction, runPermittedAction } from './server-action';

export const getDatabaseInstances = createServerFn({ method: 'GET' }).handler(() =>
	runAnyPermittedAction(
		'database_instances.list',
		['databases.read', 'databases.manage', 'websites.create'],
		async () => (await import('./server/databases')).listDatabaseInstances(),
	),
);
export const addDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCreateSchema)
	.handler(({ data }) =>
		runPermittedAction('database_instance.deploy', 'databases.manage', async (actor) =>
			(await import('./server/databases')).createDatabaseInstance(data, actor),
		),
	);
export const mutateDatabaseInstance = createServerFn({ method: 'POST' })
	.validator(databaseInstanceCommandSchema)
	.handler(({ data }) =>
		runPermittedAction('database_instance.command', 'databases.manage', async (actor) =>
			(await import('./server/databases')).commandDatabaseInstance(data, actor),
		),
	);

export const mutateDatabase = createServerFn({ method: 'POST' })
	.validator(databaseProvisionSchema)
	.handler(({ data }) =>
		runPermittedAction('database.provision', 'databases.manage', async (actor) =>
			(await import('./server/databases')).provisionDatabase(data, actor),
		),
	);

export const revealDatabasePassword = createServerFn({ method: 'POST' })
	.validator(z.object({ userId: z.uuid(), reason: z.string().trim().min(10).max(200) }).strict())
	.handler(({ data }) =>
		runPermittedAction('database.credential_reveal', 'databases.manage', async (actor) =>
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
		runPermittedAction('database.catalog', 'databases.read', async () =>
			(await import('./server/databases')).inspectDatabaseCatalog(
				data.instanceId,
				data.databaseId,
			),
		),
	);

export const getLegacyWebsiteDatabases = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('database.legacy_read', 'databases.read', async () =>
		(await import('./server/databases')).legacyWebsiteDatabases(),
	),
);
