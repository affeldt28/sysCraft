import '@tanstack/react-start/server-only';
import {
	agentIdentitySchema,
	containerDetailSchema,
	containerLogsSchema,
	containerStatsSchema,
	containersSchema,
	defaultPhpVersion,
	diskSchema,
	type PhpVersion,
	phpVersionSchema,
	servicesSchema,
	systemInfoSchema,
	systemMetricsSchema,
	websiteHostnameSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agentQuery } from './agent';
import { database } from './db';
import { auditEvents, servers, settings, snapshots } from './db/schema';
import { enrollments, validateRegistration } from './enrollment';
import { ControlError } from './errors';
import { assertPhpVersionRegistered, listPhpVersions } from './php-versions';

const INFO_CACHE_MAX = 256;
const SNAPSHOT_PRUNE_INTERVAL_MS = 5 * 60_000;
let lastSnapshotPruneAt = 0;

const infoCache = new Map<
	string,
	{ value: import('@syscraft/api-contract').SystemInfo; updatedAt: number }
>();

export async function pruneExpiredSnapshots(now = new Date()) {
	const ts = now.getTime();
	if (ts - lastSnapshotPruneAt < SNAPSHOT_PRUNE_INTERVAL_MS) return;
	lastSnapshotPruneAt = ts;
	await database()
		.db.delete(snapshots)
		.where(lt(snapshots.timestamp, new Date(ts - 7 * 86_400_000)));
}

async function cachedInfo(row: typeof servers.$inferSelect, requestId: string) {
	const cached = infoCache.get(row.id);
	if (cached && Date.now() - cached.updatedAt < 300000) return cached;
	const value = await agentQuery(
		row.endpointRef,
		'/api/v1/system/info',
		systemInfoSchema,
		requestId,
	);
	const entry = { value, updatedAt: Date.now() };
	if (infoCache.size >= INFO_CACHE_MAX) {
		const oldest = infoCache.keys().next().value;
		if (oldest !== undefined) infoCache.delete(oldest);
	}
	infoCache.set(row.id, entry);
	return entry;
}
export async function audit(
	actor: string,
	action: string,
	resourceType: string,
	resourceId: string | null,
	result: string,
	metadata: Record<string, string | number | boolean> = {},
) {
	// Metadata is assembled by callers from explicit safe fields; never pass arbitrary requests.
	await database().db.insert(auditEvents).values({
		id: crypto.randomUUID(),
		actor,
		action,
		resourceType,
		resourceId,
		result,
		metadata,
	});
}
export async function server(id: string) {
	const [row] = await database().db.select().from(servers).where(eq(servers.id, id));
	if (!row) throw new ControlError('not_found');
	return row;
}
function isLocalServerRow(row: typeof servers.$inferSelect): boolean {
	if (row.endpointRef === 'local') return true;
	if (row.transportMode === 'outbound' || row.endpointRef.startsWith('remote:')) return false;
	try {
		return enrollments(process.env)[row.endpointRef]?.transport === 'unix';
	} catch {
		return false;
	}
}
export function publicServer(row: typeof servers.$inferSelect) {
	return {
		id: row.id,
		name: row.name,
		hostname: row.hostname,
		isLocal: isLocalServerRow(row),
		transportMode: row.transportMode,
		status: row.status,
		agentVersion: row.agentVersion,
		lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
	};
}
export async function pollServer(row: typeof servers.$inferSelect, requestId: string) {
	return (await pollServerWithDisks(row, requestId)).status;
}

async function pollServerWithDisks(row: typeof servers.$inferSelect, requestId: string) {
	try {
		const identity = await agentQuery(
			row.endpointRef,
			'/api/v1/status',
			agentIdentitySchema,
			requestId,
		);
		const [info, metrics, docker, disks] = await Promise.all([
			cachedInfo(row, requestId),
			agentQuery(row.endpointRef, '/api/v1/system/metrics', systemMetricsSchema, requestId),
			agentQuery(row.endpointRef, '/api/v1/docker/containers', containersSchema, requestId)
				.then((value) => ({ state: 'available' as const, containers: value.containers }))
				.catch(() => ({ state: 'unavailable' as const, containers: [] })),
			agentQuery(
				row.endpointRef,
				'/api/v1/system/disks',
				z.array(diskSchema),
				requestId,
			).catch(() => null),
		]);
		const now = new Date();
		const rootDisk = disks?.find((d) => d.mount_point === '/') ?? disks?.[0] ?? null;
		const runningContainers =
			docker.state === 'available'
				? docker.containers.filter((c) => c.state === 'running').length
				: null;
		await database()
			.db.update(servers)
			.set({
				status: 'Connected',
				connectionState: docker.state === 'available' ? 'Online' : 'Degraded',
				protocolVersion: identity.api_version,
				agentIdentity: row.agentIdentity ?? identity.identity,
				agentVersion: identity.version,
				dockerAvailable: docker.state === 'available',
				cpuCores: info.value.logical_cpus,
				memoryTotalBytes: info.value.total_memory_bytes,
				memoryAvailableBytes: info.value.available_memory_bytes,
				diskTotalBytes: rootDisk ? rootDisk.total_bytes : null,
				diskAvailableBytes: rootDisk ? rootDisk.available_bytes : null,
				runningContainers,
				lastConnectedAt: now,
				lastHeartbeatAt: now,
				updatedAt: now,
			})
			.where(eq(servers.id, row.id));
		// One sample per server per minute, with seven days of retention. Unique index handles concurrent polls.
		if (Math.abs(now.getTime() - metrics.timestamp) <= 60000)
			await database()
				.db.insert(snapshots)
				.values({
					id: crypto.randomUUID(),
					serverId: row.id,
					timestamp: new Date(Math.floor(metrics.timestamp / 60000) * 60000),
					cpu: metrics.cpu_percent,
					memory: metrics.memory_percent,
					disk: metrics.disk_percent,
					networkRx: metrics.network_rx_bytes_per_second,
					networkTx: metrics.network_tx_bytes_per_second,
				})
				.onConflictDoNothing();
		await pruneExpiredSnapshots(now);
		return {
			status: {
				server: publicServer({
					...row,
					status: 'Connected',
					agentVersion: identity.version,
					lastConnectedAt: now,
				}),
				info: info.value,
				infoUpdatedAt: info.updatedAt,
				metrics,
				docker,
				error: null,
			},
			disks: disks ?? [],
		};
	} catch (error) {
		infoCache.delete(row.id);
		await database()
			.db.update(servers)
			.set({ status: 'Unavailable', connectionState: 'Offline', updatedAt: new Date() })
			.where(eq(servers.id, row.id));
		return {
			status: {
				server: publicServer({ ...row, status: 'Unavailable' }),
				info: null,
				infoUpdatedAt: null,
				metrics: null,
				docker: { state: 'unavailable' as const, containers: [] },
				error: error instanceof ControlError ? error.code : 'agent_unavailable',
			},
			disks: [] as z.infer<typeof diskSchema>[],
		};
	}
}
export async function overview(requestId: string) {
	const rows = await database().db.select().from(servers).orderBy(servers.createdAt).limit(20);
	// Avoid a connection burst when several hosts are disconnected.
	const results = [];
	for (let i = 0; i < rows.length; i += 4)
		results.push(
			...(await Promise.all(rows.slice(i, i + 4).map((row) => pollServer(row, requestId)))),
		);
	const events = await database()
		.db.select({
			id: auditEvents.id,
			actor: auditEvents.actor,
			action: auditEvents.action,
			resourceType: auditEvents.resourceType,
			resourceId: auditEvents.resourceId,
			timestamp: auditEvents.timestamp,
			result: auditEvents.result,
		})
		.from(auditEvents)
		.orderBy(desc(auditEvents.timestamp))
		.limit(20);
	return {
		servers: results,
		events: events.map((event) => ({ ...event, timestamp: event.timestamp.toISOString() })),
	};
}
export async function scopedOverview() {
	const rows = await database().db.select().from(servers).orderBy(servers.createdAt).limit(20);
	return {
		servers: rows.map((row) => ({
			server: publicServer(row),
			info: null,
			infoUpdatedAt: null,
			metrics: null,
			docker: { state: 'unavailable' as const, containers: [] },
			error: null,
		})),
		events: [] as Array<{
			id: string;
			actor: string;
			action: string;
			resourceType: string;
			resourceId: string | null;
			timestamp: string;
			result: string;
		}>,
	};
}
export async function register(value: unknown, actor: string) {
	let input: ReturnType<typeof validateRegistration>;
	try {
		input = validateRegistration(value, process.env);
	} catch {
		throw new ControlError('validation_error');
	}
	const id = crypto.randomUUID();
	await database().db.transaction(async (tx) => {
		// Registration is serialized to enforce a modest initial enrollment limit.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711822)`);
		if ((await tx.select({ id: servers.id }).from(servers).limit(20)).length >= 20)
			throw new ControlError('validation_error');
		const [existing] = await tx
			.select({ id: servers.id })
			.from(servers)
			.where(eq(servers.endpointRef, input.endpointRef))
			.limit(1);
		if (existing) throw new ControlError('conflict');
		try {
			await tx.insert(servers).values({ id, ...input });
		} catch (error) {
			const pgCode =
				typeof error === 'object' && error !== null && 'code' in error
					? (error as { code?: unknown }).code
					: undefined;
			if (pgCode === '23505') throw new ControlError('conflict');
			throw error;
		}
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'server.register',
			resourceType: 'server',
			resourceId: id,
			result: 'Success',
		});
	});
	return { id };
}
export async function serverDetails(id: string, requestId: string) {
	const row = await server(id);
	const { status, disks } = await pollServerWithDisks(row, requestId);
	if (!status.info)
		return {
			...status,
			disks: [],
			services: { status: 'unavailable' as const, services: [] },
			history: [],
		};
	const [services, history] = await Promise.all([
		agentQuery(row.endpointRef, '/api/v1/system/services', servicesSchema, requestId),
		database()
			.db.select()
			.from(snapshots)
			.where(and(eq(snapshots.serverId, id), lt(snapshots.timestamp, new Date())))
			.orderBy(desc(snapshots.timestamp))
			.limit(60),
	]);
	return {
		...status,
		disks,
		services,
		history: history.map((value) => ({ ...value, timestamp: value.timestamp.toISOString() })),
	};
}
export async function containerDetails(serverId: string, id: string, requestId: string) {
	const row = await server(serverId);
	const detail = await agentQuery(
		row.endpointRef,
		`/api/v1/docker/containers/${id}`,
		containerDetailSchema,
		requestId,
	);
	const stats = await agentQuery(
		row.endpointRef,
		`/api/v1/docker/containers/${id}/stats`,
		containerStatsSchema,
		requestId,
	).catch(() => null);
	return { server: publicServer(row), detail, stats };
}
export async function containerLogs(
	serverId: string,
	id: string,
	tail: number,
	actor: string,
	requestId: string,
) {
	const row = await server(serverId);
	const logs = await agentQuery(
		row.endpointRef,
		`/api/v1/docker/containers/${id}/logs?tail=${tail}`,
		containerLogsSchema,
		requestId,
	);
	await audit(actor, 'container.logs.read', 'container', id, 'Success', {
		tail,
		truncated: logs.truncated,
	});
	return logs;
}
export async function saveSettings(
	value: { appName?: string; defaultDomain?: string; defaultPhpVersion?: PhpVersion },
	actor: string,
) {
	const rawDomain = value.defaultDomain;
	const normalizedDomain =
		rawDomain === undefined
			? undefined
			: rawDomain.trim() === ''
				? ''
				: websiteHostnameSchema.parse(rawDomain);
	let savedValue = { appName: 'SysCraft', defaultDomain: '', defaultPhpVersion };
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711824)`);
		if (value.defaultPhpVersion) await assertPhpVersionRegistered(value.defaultPhpVersion, tx);
		const [existing] = await tx.select().from(settings).where(eq(settings.key, 'general'));
		const existingDomain =
			typeof existing?.value.defaultDomain === 'string' ? existing.value.defaultDomain : '';
		savedValue = {
			appName:
				value.appName ??
				(typeof existing?.value.appName === 'string' ? existing.value.appName : 'SysCraft'),
			defaultPhpVersion:
				value.defaultPhpVersion ??
				phpVersionSchema.safeParse(existing?.value.defaultPhpVersion).data ??
				defaultPhpVersion,
			defaultDomain: normalizedDomain ?? existingDomain,
		};
		await tx
			.insert(settings)
			.values({ key: 'general', value: { ...existing?.value, ...savedValue } })
			.onConflictDoUpdate({
				target: settings.key,
				set: { value: { ...existing?.value, ...savedValue }, updatedAt: new Date() },
			});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'settings.update',
			resourceType: 'settings',
			resourceId: 'general',
			result: 'Success',
		});
	});
	return savedValue;
}
export async function preferences(includeEndpoints = false) {
	const [row] = await database().db.select().from(settings).where(eq(settings.key, 'general'));
	return {
		appName: typeof row?.value.appName === 'string' ? row.value.appName : 'SysCraft',
		defaultPhpVersion:
			phpVersionSchema.safeParse(row?.value.defaultPhpVersion).data ?? defaultPhpVersion,
		defaultDomain: typeof row?.value.defaultDomain === 'string' ? row.value.defaultDomain : '',
		phpVersions: await listPhpVersions(),
		endpoints: includeEndpoints ? Object.keys(enrollments(process.env)) : [],
	};
}
