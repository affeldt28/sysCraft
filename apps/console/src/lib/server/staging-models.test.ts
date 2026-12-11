import {
	stagingCreateSchema,
	stagingPromoteSchema,
	stagingSyncSchema,
	websiteCloneSchema,
} from '@syscraft/api-contract';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import type { websites } from './db/schema';
import { publicWebsite } from './websites';

describe('staging and cloning contracts', () => {
	it('validates staging creation protection and rejects malformed passwords or empty CIDRs', () => {
		const base = {
			idempotencyKey: crypto.randomUUID(),
			sourceWebsiteId: crypto.randomUUID(),
			name: 'staging-shop',
			hostname: 'staging.example.com',
		};

		expect(stagingCreateSchema.safeParse(base).success).toBe(true);

		expect(
			stagingCreateSchema.safeParse({
				...base,
				accessProtection: {
					mode: 'basic_auth',
					basicAuthUsername: 'reviewer',
					basicAuthPassword: 'short',
					allowedCidrs: [],
					blockIndexing: true,
				},
			}).success,
		).toBe(false);

		expect(
			stagingCreateSchema.safeParse({
				...base,
				accessProtection: {
					mode: 'basic_auth',
					basicAuthUsername: 'reviewer',
					basicAuthPassword: 'bad:password-with-colon',
					allowedCidrs: [],
					blockIndexing: true,
				},
			}).success,
		).toBe(false);

		expect(
			stagingCreateSchema.safeParse({
				...base,
				accessProtection: {
					mode: 'ip_allowlist',
					allowedCidrs: [],
					blockIndexing: true,
				},
			}).success,
		).toBe(false);

		expect(
			stagingCreateSchema.safeParse({
				...base,
				accessProtection: {
					mode: 'basic_auth_and_ip',
					basicAuthUsername: 'reviewer',
					basicAuthPassword: 'valid-strong-password-123',
					allowedCidrs: ['203.0.113.0/24'],
					blockIndexing: true,
				},
			}).success,
		).toBe(true);
	});

	it('requires explicit overwrite acknowledgment on promotion and validates clone input', () => {
		const promoBase = {
			idempotencyKey: crypto.randomUUID(),
			stagingWebsiteId: crypto.randomUUID(),
			mode: 'files_and_database' as const,
			confirmProductionDomain: 'Shop.Example.COM',
		};
		expect(
			stagingPromoteSchema.safeParse({ ...promoBase, acknowledgeOverwrite: false }).success,
		).toBe(false);
		const parsed = stagingPromoteSchema.parse({ ...promoBase, acknowledgeOverwrite: true });
		expect(parsed.confirmProductionDomain).toBe('shop.example.com');

		expect(
			stagingSyncSchema.parse({
				idempotencyKey: crypto.randomUUID(),
				stagingWebsiteId: crypto.randomUUID(),
				mode: 'database_only',
			}).mode,
		).toBe('database_only');

		const cloned = websiteCloneSchema.parse({
			idempotencyKey: crypto.randomUUID(),
			sourceWebsiteId: crypto.randomUUID(),
			targetServerId: crypto.randomUUID(),
			name: 'shop-copy',
			hostname: 'clone.example.com',
		});
		expect(cloned.environmentKind).toBe('production');
	});

	it('sanitizes stagingConfig and strips private hashes in publicWebsite', () => {
		const row = {
			id: crypto.randomUUID(),
			name: 'stg',
			type: 'wordpress',
			title: 'Staging',
			description: '',
			primaryDomain: 'stg.example.com',
			serverId: crypto.randomUUID(),
			projectId: null,
			sourceWebsiteId: crypto.randomUUID(),
			environmentKind: 'staging',
			lastSyncedAt: new Date('2026-12-10T10:00:00.000Z'),
			stagingConfig: {
				accessProtection: {
					mode: 'basic_auth',
					basicAuthUsername: 'qa',
					basicAuthPassword: 'should-never-leak-password',
					allowedCidrs: [],
					blockIndexing: true,
				},
				safetyConfig: {
					wpEnvironmentType: 'staging',
					disableOutboundMail: true,
					disableWpCron: true,
					blockIndexing: true,
					blockExternalHttp: false,
				},
			},
			runtime: {
				type: 'wordpress',
				version_policy: 'stable',
				php: {
					version: '8.4',
					memory_mib: 128,
					upload_mib: 64,
					execution_seconds: 60,
					opcache: true,
				},
				cpu_cores: 1,
				memory_mib: 512,
				restart_policy: 'unless-stopped',
			},
			desiredState: 'running',
			observedState: 'running',
			provisioningStatus: 'Completed',
			createdBy: 'admin',
			createdAt: new Date(),
			updatedAt: new Date(),
			lastDeploymentAt: new Date(),
			observation: {},
			encryptedSecrets: 'secret-blob',
			creationKey: 'k',
			creationFingerprint: 'f',
			deletedAt: null,
		} as typeof websites.$inferSelect;

		const dto = publicWebsite(row);
		expect(dto.environmentKind).toBe('staging');
		expect(dto.sourceWebsiteId).toBe(row.sourceWebsiteId);
		expect(dto.lastSyncedAt).toBe('2026-12-10T10:00:00.000Z');
		expect(JSON.stringify(dto)).not.toContain('should-never-leak-password');
		expect(JSON.stringify(dto)).not.toContain('secret-blob');
	});
});
