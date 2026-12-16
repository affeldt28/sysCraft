import {
	backupPolicySchema,
	backupRepositoryCommandSchema,
	backupRepositoryCreateSchema,
	backupRequestSchema,
	backupRestoreSchema,
} from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function runAuthenticated<T>(operation: string, fn: (actor: string) => Promise<T>) {
	return (await import('./server/action')).runAuthenticated(operation, (actor) => fn(actor));
}
export const getBackups = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('backups.list', async (actor) => {
		const { requirePermission } = await import('./server/rbac');
		await requirePermission(actor, 'backups.read');
		return (await import('./server/backups')).backupOverview();
	}),
);
export const addBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCreateSchema)
	.handler(({ data }) =>
		runAuthenticated('backup_repository.create', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).createRepository(data, actor);
		}),
	);
export const mutateBackupRepository = createServerFn({ method: 'POST' })
	.validator(backupRepositoryCommandSchema)
	.handler(({ data }) =>
		runAuthenticated('backup_repository.command', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).commandRepository(data, actor);
		}),
	);
export const exportBackupRecovery = createServerFn({ method: 'POST' })
	.validator(z.object({ repositoryId: z.uuid(), confirmName: z.string() }).strict())
	.handler(({ data }) =>
		runAuthenticated('backup_repository.recovery_export', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).exportRepositoryRecovery(
				data.repositoryId,
				data.confirmName,
				actor,
			);
		}),
	);

export const saveBackupSchedule = createServerFn({ method: 'POST' })
	.validator(backupPolicySchema)
	.handler(({ data }) =>
		runAuthenticated('backup_policy.save', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).saveBackupPolicy(data, actor);
		}),
	);
export const createBackup = createServerFn({ method: 'POST' })
	.validator(backupRequestSchema)
	.handler(({ data }) =>
		runAuthenticated('backup.create', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).requestBackup(data, actor);
		}),
	);

export const getBackupSources = createServerFn({ method: 'GET' }).handler(() =>
	runAuthenticated('backups.sources', async (actor) => {
		const { requirePermission } = await import('./server/rbac');
		await requirePermission(actor, 'backups.read');
		return (await import('./server/backups')).backupSources();
	}),
);

export const createBackupRestore = createServerFn({ method: 'POST' })
	.validator(backupRestoreSchema)
	.handler(({ data }) =>
		runAuthenticated('backup.restore', async (actor) => {
			const { requirePermission } = await import('./server/rbac');
			await requirePermission(actor, 'backups.manage');
			return (await import('./server/backups')).requestRestore(data, actor);
		}),
	);
