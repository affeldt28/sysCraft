import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { closeDatabase, initializeDatabase } from './db';
import { collectOperationalDiagnostics } from './diagnostics';
import { preferences } from './infrastructure';
import { formatStructuredLog, redactLogValue } from './logger';
import {
	authorizeMetricsRequest,
	collectControlPlaneMetrics,
	formatPrometheusMetrics,
	recordAgentRpcMetric,
	recordRequestMetric,
} from './metrics';

describe('observability: structured logging, metrics, and diagnostics', () => {
	it('redacts sensitive credentials and keys in structured logs while preserving correlation IDs', () => {
		const redacted = redactLogValue({
			requestId: 'req-123',
			operationId: 'op-456',
			serverId: 'srv-789',
			token: 'secret-token-value',
			password: 'super-secret-password',
			signingKey: '0123456789abcdef',
			tokenFingerprint: 'sha256:abcd',
			nested: { authorization: 'Bearer xyz', status: 'ok' },
		}) as Record<string, unknown>;

		expect(redacted.requestId).toBe('req-123');
		expect(redacted.operationId).toBe('op-456');
		expect(redacted.token).toBe('[REDACTED]');
		expect(redacted.password).toBe('[REDACTED]');
		expect(redacted.signingKey).toBe('[REDACTED]');
		expect(redacted.tokenFingerprint).toBe('sha256:abcd');
		expect((redacted.nested as Record<string, unknown>).authorization).toBe('[REDACTED]');
		expect((redacted.nested as Record<string, unknown>).status).toBe('ok');

		const line = formatStructuredLog('info', 'syscraft-web', 'op_done', {
			requestId: 'req-123',
			apiKey: 'secret-api-key',
		});
		expect(line).not.toContain('secret-api-key');
		const parsed = JSON.parse(line) as Record<string, unknown>;
		expect(parsed.component).toBe('syscraft-web');
		expect(parsed.level).toBe('info');
		expect(parsed.timestamp).toBeTypeOf('string');
	});

	it('enforces bearer token auth on metrics and collects Prometheus + diagnostics without leaking secrets', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-obs-test-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = join(directory, 'pg');
		process.env.BETTER_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'a'.repeat(64);
		process.env.SYSCRAFT_METRICS_TOKEN = 'metrics-secret-token-123456';
		delete process.env.DATABASE_URL;

		try {
			await initializeDatabase();
			expect(await authorizeMetricsRequest(new Headers())).toBe(false);
			expect(
				await authorizeMetricsRequest(
					new Headers({ authorization: 'Bearer wrong-token-1234567890' }),
				),
			).toBe(false);
			expect(
				await authorizeMetricsRequest(
					new Headers({ authorization: 'Bearer metrics-secret-token-123456' }),
				),
			).toBe(true);

			recordRequestMetric('test.op', 42, true);
			recordAgentRpcMetric(true);
			const snapshot = await collectControlPlaneMetrics();
			expect(snapshot.httpRequestsTotal).toBeGreaterThanOrEqual(1);
			expect(snapshot.agentRpcTotal).toBeGreaterThanOrEqual(1);
			const prom = formatPrometheusMetrics(snapshot);
			expect(prom).toContain('syscraft_control_plane_info');
			expect(prom).toContain('syscraft_db_pool_connections');
			expect(prom).toContain('syscraft_operations_total');

			const diagnostics = await collectOperationalDiagnostics();
			expect(diagnostics.checks.database).toBe('ok');
			expect(diagnostics.checks.migrations).toContain('ok');
			const serialized = JSON.stringify(diagnostics);
			expect(serialized).not.toContain('0123456789abcdef0123456789abcdef');
			expect(serialized).not.toContain('a'.repeat(64));

			const limitedPrefs = await preferences(false);
			expect(limitedPrefs.endpoints).toEqual([]);
			const adminPrefs = await preferences(true);
			expect(adminPrefs.endpoints).toContain('local');
		} finally {
			await closeDatabase();
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
