import {
	backupPolicySchema,
	backupRepositoryCommandSchema,
	backupRepositoryCreateSchema,
	backupRequestSchema,
	backupRestoreSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runPermittedAction } from './server-action';

export const getBackups = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('backups.list', 'backups.read', async () =>
		(await import('./server/backups')).backupOverview(),
	),
);
export const addBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCreateSchema)
	.handler(({ data }) =>
		runPermittedAction('backup_repository.create', 'backups.manage', async (actor) =>
			(await import('./server/backups')).createRepository(data, actor),
		),
	);
export const mutateBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCommandSchema)
	.handler(({ data }) =>
		runPermittedAction('backup_repository.command', 'backups.manage', async (actor) =>
			(await import('./server/backups')).commandRepository(data, actor),
		),
	);
export const exportBackupRecovery = createServerFn({ method: 'POST' })
	.validator(z.object({ repositoryId: z.uuid(), confirmName: z.string() }).strict())
	.handler(({ data }) =>
		runPermittedAction('backup_repository.recovery_export', 'backups.manage', async (actor) =>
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
		runPermittedAction('backup_policy.save', 'backups.manage', async (actor) =>
			(await import('./server/backups')).saveBackupPolicy(data, actor),
		),
	);
export const createBackup = createServerFn({ method: 'POST' })
	.validator(backupRequestSchema)
	.handler(({ data }) =>
		runPermittedAction('backup.create', 'backups.manage', async (actor) =>
			(await import('./server/backups')).requestBackup(data, actor),
		),
	);

export const getBackupSources = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('backups.sources', 'backups.read', async () =>
		(await import('./server/backups')).backupSources(),
	),
);

export const createBackupRestore = createServerFn({ method: 'POST' })
	.validator(backupRestoreSchema)
	.handler(({ data }) =>
		runPermittedAction('backup.restore', 'backups.manage', async (actor) =>
			(await import('./server/backups')).requestRestore(data, actor),
		),
	);
