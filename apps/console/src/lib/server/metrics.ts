import '@tanstack/react-start/server-only';
import { timingSafeEqual } from 'node:crypto';
import { SYSCRAFT_CHANNEL, SYSCRAFT_VERSION } from '@syscraft/api-contract';
import { eq, sql } from 'drizzle-orm';
import { isAdministrator } from '../runtime';
import { auth } from './auth';
import { database } from './db';
import { backupRuns, operations, securityInstallations, servers, user } from './db/schema';

interface MetricState {
	requestsTotal: Map<string, number>;
	requestErrorsTotal: Map<string, number>;
	requestDurationMsSum: Map<string, number>;
	agentRpcTotal: Map<string, number>;
	agentRpcErrorsTotal: Map<string, number>;
}

const globals = globalThis as typeof globalThis & {
	__sysCraftMetrics?: MetricState;
};

function state(): MetricState {
	globals.__sysCraftMetrics ??= {
		requestsTotal: new Map(),
		requestErrorsTotal: new Map(),
		requestDurationMsSum: new Map(),
		agentRpcTotal: new Map(),
		agentRpcErrorsTotal: new Map(),
	};
	return globals.__sysCraftMetrics;
}

export function recordRequestMetric(operation: string, durationMs: number, ok: boolean): void {
	const m = state();
	m.requestsTotal.set(operation, (m.requestsTotal.get(operation) ?? 0) + 1);
	m.requestDurationMsSum.set(
		operation,
		(m.requestDurationMsSum.get(operation) ?? 0) + durationMs,
	);
	if (!ok) {
		m.requestErrorsTotal.set(operation, (m.requestErrorsTotal.get(operation) ?? 0) + 1);
	}
}

export function recordAgentRpcMetric(ok: boolean): void {
	const m = state();
	m.agentRpcTotal.set('all', (m.agentRpcTotal.get('all') ?? 0) + 1);
	if (!ok) {
		m.agentRpcErrorsTotal.set('all', (m.agentRpcErrorsTotal.get('all') ?? 0) + 1);
	}
}

export async function authorizeMetricsRequest(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): Promise<boolean> {
	const configured = env.SYSCRAFT_METRICS_TOKEN;
	const header = headers.get('authorization');
	if (configured && configured.length >= 16 && header?.startsWith('Bearer ')) {
		const supplied = header.slice('Bearer '.length).trim();
		const left = Buffer.from(configured, 'utf8');
		const right = Buffer.from(supplied, 'utf8');
		if (left.length === right.length && timingSafeEqual(left, right)) {
			return true;
		}
	}
	try {
		const session = await auth().api.getSession({ headers });
		if (!session) return false;
		const [row] = await database()
			.db.select({ role: user.role, disabled: user.disabled })
			.from(user)
			.where(eq(user.id, session.user.id))
			.limit(1);
		return Boolean(row && !row.disabled && isAdministrator({ user: { role: row.role } }));
	} catch {
		return false;
	}
}

export interface ControlPlaneMetricsSnapshot {
	version: string;
	channel: string;
	uptimeSeconds: number;
	memoryRssBytes: number;
	databasePool: {
		kind: 'postgres' | 'pglite';
		total: number;
		idle: number;
		waiting: number;
	};
	serversByConnectionState: Record<string, number>;
	operationsByStatus: Record<string, number>;
	backupFailures24h: number;
	securityByHealth: Record<string, number>;
	httpRequestsTotal: number;
	httpRequestErrorsTotal: number;
	httpRequestDurationMsSum: number;
	agentRpcTotal: number;
	agentRpcErrorsTotal: number;
}

export async function collectControlPlaneMetrics(): Promise<ControlPlaneMetricsSnapshot> {
	const dbHandle = database();
	const databasePool =
		dbHandle.kind === 'postgres'
			? {
					kind: 'postgres' as const,
					total: dbHandle.pool.totalCount,
					idle: dbHandle.pool.idleCount,
					waiting: dbHandle.pool.waitingCount,
				}
			: { kind: 'pglite' as const, total: 1, idle: 0, waiting: 0 };

	const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
	const [serverRows, opRows, failedBackups, securityRows] = await Promise.all([
		dbHandle.db
			.select({ state: servers.connectionState, count: sql<number>`count(*)::int` })
			.from(servers)
			.groupBy(servers.connectionState),
		dbHandle.db
			.select({ status: operations.status, count: sql<number>`count(*)::int` })
			.from(operations)
			.groupBy(operations.status),
		dbHandle.db
			.select({ count: sql<number>`count(*)::int` })
			.from(backupRuns)
			.where(sql`${backupRuns.status} = 'Failed' AND ${backupRuns.createdAt} >= ${since}`),
		dbHandle.db
			.select({
				observed: securityInstallations.observed,
				desired: securityInstallations.desired,
			})
			.from(securityInstallations),
	]);

	const serversByConnectionState: Record<string, number> = {};
	for (const row of serverRows) {
		serversByConnectionState[row.state] = Number(row.count);
	}
	const operationsByStatus: Record<string, number> = {};
	for (const row of opRows) {
		operationsByStatus[row.status] = Number(row.count);
	}
	const securityByHealth: Record<string, number> = {};
	for (const row of securityRows) {
		const health = row.observed?.lapi ?? (row.desired ? 'unknown' : 'uninstalled');
		securityByHealth[health] = (securityByHealth[health] ?? 0) + 1;
	}

	const m = state();
	let httpRequestsTotal = 0;
	for (const v of m.requestsTotal.values()) httpRequestsTotal += v;
	let httpRequestErrorsTotal = 0;
	for (const v of m.requestErrorsTotal.values()) httpRequestErrorsTotal += v;
	let httpRequestDurationMsSum = 0;
	for (const v of m.requestDurationMsSum.values()) httpRequestDurationMsSum += v;

	return {
		version: SYSCRAFT_VERSION,
		channel: SYSCRAFT_CHANNEL,
		uptimeSeconds: Math.floor(process.uptime()),
		memoryRssBytes: process.memoryUsage().rss,
		databasePool,
		serversByConnectionState,
		operationsByStatus,
		backupFailures24h: Number(failedBackups[0]?.count ?? 0),
		securityByHealth,
		httpRequestsTotal,
		httpRequestErrorsTotal,
		httpRequestDurationMsSum,
		agentRpcTotal: m.agentRpcTotal.get('all') ?? 0,
		agentRpcErrorsTotal: m.agentRpcErrorsTotal.get('all') ?? 0,
	};
}

function escapeLabel(value: string): string {
	return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
}

export function formatPrometheusMetrics(snapshot: ControlPlaneMetricsSnapshot): string {
	const lines: string[] = [
		'# HELP syscraft_control_plane_info SysCraft control plane version metadata.',
		'# TYPE syscraft_control_plane_info gauge',
		`syscraft_control_plane_info{version="${escapeLabel(snapshot.version)}",channel="${escapeLabel(snapshot.channel)}"} 1`,
		'# HELP syscraft_process_uptime_seconds Control plane process uptime in seconds.',
		'# TYPE syscraft_process_uptime_seconds gauge',
		`syscraft_process_uptime_seconds ${snapshot.uptimeSeconds}`,
		'# HELP syscraft_process_resident_memory_bytes Control plane resident memory in bytes.',
		'# TYPE syscraft_process_resident_memory_bytes gauge',
		`syscraft_process_resident_memory_bytes ${snapshot.memoryRssBytes}`,
		'# HELP syscraft_db_pool_connections Database pool connections by state.',
		'# TYPE syscraft_db_pool_connections gauge',
		`syscraft_db_pool_connections{state="total"} ${snapshot.databasePool.total}`,
		`syscraft_db_pool_connections{state="idle"} ${snapshot.databasePool.idle}`,
		`syscraft_db_pool_connections{state="waiting"} ${snapshot.databasePool.waiting}`,
		'# HELP syscraft_servers_total Managed servers by connection state.',
		'# TYPE syscraft_servers_total gauge',
	];

	for (const [key, count] of Object.entries(snapshot.serversByConnectionState)) {
		lines.push(`syscraft_servers_total{connection_state="${escapeLabel(key)}"} ${count}`);
	}
	lines.push(
		'# HELP syscraft_operations_total Infrastructure operations by status.',
		'# TYPE syscraft_operations_total gauge',
	);
	for (const [key, count] of Object.entries(snapshot.operationsByStatus)) {
		lines.push(`syscraft_operations_total{status="${escapeLabel(key)}"} ${count}`);
	}
	lines.push(
		'# HELP syscraft_backup_failures_24h Failed backup runs in the last 24 hours.',
		'# TYPE syscraft_backup_failures_24h gauge',
		`syscraft_backup_failures_24h ${snapshot.backupFailures24h}`,
		'# HELP syscraft_security_installations_total Security integrations by observed health.',
		'# TYPE syscraft_security_installations_total gauge',
	);
	for (const [key, count] of Object.entries(snapshot.securityByHealth)) {
		lines.push(`syscraft_security_installations_total{health="${escapeLabel(key)}"} ${count}`);
	}
	lines.push(
		'# HELP syscraft_http_requests_total Control plane server action requests.',
		'# TYPE syscraft_http_requests_total counter',
		`syscraft_http_requests_total ${snapshot.httpRequestsTotal}`,
		'# HELP syscraft_http_request_errors_total Control plane server action failures.',
		'# TYPE syscraft_http_request_errors_total counter',
		`syscraft_http_request_errors_total ${snapshot.httpRequestErrorsTotal}`,
		'# HELP syscraft_http_request_duration_ms_sum Total control plane action duration in ms.',
		'# TYPE syscraft_http_request_duration_ms_sum counter',
		`syscraft_http_request_duration_ms_sum ${snapshot.httpRequestDurationMsSum}`,
		'# HELP syscraft_agent_rpc_total Outbound and local agent RPC calls.',
		'# TYPE syscraft_agent_rpc_total counter',
		`syscraft_agent_rpc_total ${snapshot.agentRpcTotal}`,
		'# HELP syscraft_agent_rpc_errors_total Failed agent RPC calls.',
		'# TYPE syscraft_agent_rpc_errors_total counter',
		`syscraft_agent_rpc_errors_total ${snapshot.agentRpcErrorsTotal}`,
	);
	// Unused import guard for gte if needed; keep cleanly formatted.
	return `${lines.join('\n')}\n`;
}
