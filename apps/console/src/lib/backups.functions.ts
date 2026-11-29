import {
	backupPolicySchema,
	backupRepositoryCommandSchema,
	backupRepositoryCreateSchema,
	backupRequestSchema,
	backupRestoreSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}
export const getBackups = createServerFn({ method: 'GET' }).handler(() =>
	run('backups.list', async () => (await import('./server/backups')).backupOverview()),
);
export const addBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCreateSchema)
	.handler(({ data }) =>
		run('backup_repository.create', async (actor) =>
			(await import('./server/backups')).createRepository(data, actor),
		),
	);
export const mutateBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCommandSchema)
	.handler(({ data }) =>
		run('backup_repository.command', async (actor) =>
			(await import('./server/backups')).commandRepository(data, actor),
		),
	);
export const exportBackupRecovery = createServerFn({ method: 'POST' })
	.validator(z.object({ repositoryId: z.uuid(), confirmName: z.string() }).strict())
	.handler(({ data }) =>
		run('backup_repository.recovery_export', async (actor) =>
			(await import('./server/backups')).exportRepositoryRecovery(
				data.repositoryId,
				data.confirmName,
				actor,
			),
		),
	);

export const saveBackupSchedule = createServerFn({ method: 'POST' })
	.validator(backupPolicySchema)
	.handler(({ data }) =>
		run('backup_policy.save', async (actor) =>
			(await import('./server/backups')).saveBackupPolicy(data, actor),
		),
	);
export const createBackup = createServerFn({ method: 'POST' })
	.validator(backupRequestSchema)
	.handler(({ data }) =>
		run('backup.create', async (actor) =>
			(await import('./server/backups')).requestBackup(data, actor),
		),
	);

export const getBackupSources = createServerFn({ method: 'GET' }).handler(() =>
	run('backups.sources', async () => (await import('./server/backups')).backupSources()),
);

export const createBackupRestore = createServerFn({ method: 'POST' })
	.validator(backupRestoreSchema)
	.handler(({ data }) =>
		run('backup.restore', async (actor) =>
			(await import('./server/backups')).requestRestore(data, actor),
		),
	);
