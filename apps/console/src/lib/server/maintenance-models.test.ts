import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maintenancePolicyUpsertSchema, maintenanceRunTriggerSchema } from '@syscraft/api-contract';
import { describe, expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { maintenancePolicies, maintenanceRuns, notifications } from './db/schema';

describe('maintenance schemas and contracts', () => {
	it('validates maintenance policy and manual run payloads', () => {
		const validPolicy = maintenancePolicyUpsertSchema.parse({
			websiteId: crypto.randomUUID(),
			enabled: true,
			scheduleCron: '0 3 * * 0',
			timezone: 'UTC',
			coreMode: 'auto',
			pluginMode: 'notify',
			themeMode: 'manual',
			requireBackup: true,
			backupMaxAgeHours: 24,
		});
		expect(validPolicy.coreMode).toBe('auto');

		const validTrigger = maintenanceRunTriggerSchema.parse({
			idempotencyKey: crypto.randomUUID(),
			websiteId: validPolicy.websiteId,
			scopes: ['core', 'plugins'],
			checkOnly: true,
		});
		expect(validTrigger.checkOnly).toBe(true);

		expect(() =>
			maintenancePolicyUpsertSchema.parse({
				websiteId: validPolicy.websiteId,
				enabled: true,
				scheduleCron: '0 3 * * 0',
				coreMode: 'force',
				pluginMode: 'notify',
				themeMode: 'manual',
			}),
		).toThrow();
	});

	it('initializes maintenancePolicies, maintenanceRuns, and notifications tables', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-maint-schema-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'f'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'g'.repeat(64);

		try {
			await initializeDatabase();
			expect(await database().db.select().from(maintenancePolicies)).toEqual([]);
			expect(await database().db.select().from(maintenanceRuns)).toEqual([]);
			expect(await database().db.select().from(notifications)).toEqual([]);
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
