import '@tanstack/react-start/server-only';
import { agentIdentitySchema } from '@syscraft/api-contract';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { packageJobRequest } from '../host-packages.functions';
import { agentQuery, requestAgent } from './agent';
import { database } from './db';
import { auditEvents, servers, settings } from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';

const key = 'host-package-jobs';
const lock = sql`SELECT pg_advisory_xact_lock(4711864)`;
type Tx = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];
type Request = z.infer<typeof packageJobRequest>;
type Status =
	| 'queued'
	| 'dispatching'
	| 'submitting'
	| 'running'
	| 'succeeded'
	| 'failed'
	| 'interrupted'
	| 'expired'
	| 'cancelled';
type Job = {
	id: string;
	serverId: string;
	serverName: string;
	action: Request['action'];
	package?: string;
	start: number;
	end: number;
	status: Status;
	detail?: string;
	lastAttempt?: number;
};

const agentStatus = z.object({
	status: z.enum(['unknown', 'running', 'succeeded', 'failed', 'interrupted']),
});
const packageRow = z.object({ name: z.string().max(128), version: z.string().max(120) });
const inventorySchema = z.object({
	manager: z.enum(['apt', 'dnf']),
	security: z.boolean(),
	rebootRequired: z.boolean(),
	truncated: z.boolean(),
	updates: z.array(packageRow).max(1000).nullable(),
	packages: z
		.array(z.object({ name: z.string().max(128), version: z.string().max(120) }))
		.max(2000),
});

async function readJobs(db: ReturnType<typeof database>['db'] | Tx) {
	const [row] = await db
		.select({ value: settings.value })
		.from(settings)
		.where(eq(settings.key, key));
	return (row?.value.jobs ?? []) as Job[];
}
async function writeJobs(tx: Tx, jobs: Job[]) {
	const value = { jobs };
	await tx
		.insert(settings)
		.values({ key, value })
		.onConflictDoUpdate({
			target: settings.key,
			set: { value, updatedAt: new Date() },
		});
}
export async function listPackageJobs() {
	const db = database().db;
	const [hosts, jobs] = await Promise.all([
		db
			.select({ id: servers.id, name: servers.name })
			.from(servers)
			.orderBy(servers.name, servers.id),
		readJobs(db),
	]);
	return { hosts, jobs: jobs.slice().reverse() };
}
export async function inventory(id: string, requestId: string) {
	const host = await server(id);
	return agentQuery(host.endpointRef, '/api/v1/system/packages', inventorySchema, requestId);
}

export async function queueJobs(request: Request, actor: string) {
	const now = Date.now();
	const start = request.window ? Date.parse(request.window.start) : now;
	const end = request.window ? Date.parse(request.window.end) : now + 24 * 60 * 60 * 1000;
	if (start < now - 60_000 || end <= now || end <= start || end - start > 24 * 60 * 60 * 1000)
		throw new ControlError('validation_error');
	return database().db.transaction(async (tx) => {
		await tx.execute(lock);
		const hosts = await tx
			.select({ id: servers.id, name: servers.name })
			.from(servers)
			.where(request.serverId ? eq(servers.id, request.serverId) : undefined)
			.orderBy(servers.name, servers.id);
		if (!hosts.length) throw new ControlError('not_found');
		const jobs = await readJobs(tx);
		const pending = jobs.filter(({ status }) =>
			['queued', 'dispatching', 'submitting', 'running'].includes(status),
		);
		if (pending.length + hosts.length > 1000) throw new ControlError('conflict');
		if (
			hosts.some((host) =>
				pending.some(
					(job) => job.serverId === host.id && job.start < end && start < job.end,
				),
			)
		)
			throw new ControlError('conflict');
		const added = hosts.map(
			(host): Job => ({
				id: crypto.randomUUID(),
				serverId: host.id,
				serverName: host.name,
				action: request.action,
				package: request.package,
				start,
				end,
				status: 'queued',
			}),
		);
		const retained = new Set([...pending, ...jobs.slice(-100)]);
		await writeJobs(tx, [...retained, ...added]);
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'packages.queue',
			resourceType: 'server',
			resourceId: request.serverId ?? 'fleet',
			result: 'Success',
			metadata: {
				action: request.action,
				jobCount: added.length,
				start,
				end,
				...(request.package ? { package: request.package } : {}),
			},
		});
		return { count: added.length };
	});
}

export async function cancelJob(id: string, actor: string) {
	return database().db.transaction(async (tx) => {
		await tx.execute(lock);
		const jobs = await readJobs(tx);
		const job = jobs.find((entry) => entry.id === id);
		if (!job) throw new ControlError('not_found');
		if (job.status !== 'queued' || job.lastAttempt) throw new ControlError('conflict');
		job.status = 'cancelled';
		await writeJobs(tx, jobs);
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'packages.cancel',
			resourceType: 'server',
			resourceId: job.serverId,
			result: 'Success',
			metadata: { jobId: id },
		});
		return { id };
	});
}

let nextCheck = 0;
let working = false;
export function scheduleHostPackages() {
	if (process.env.NODE_ENV === 'test' || working || Date.now() < nextCheck) return;
	working = true;
	nextCheck = Date.now() + 5000;
	void processJobs()
		.catch(() => {
			void import('./logger').then(({ logEvent }) =>
				logEvent('warn', 'syscraft-worker', 'host_package_worker_failed', {}),
			);
		})
		.finally(() => {
			working = false;
		});
}

async function processJobs() {
	// Phase 1: short lock to expire stale queued jobs and claim or select the next active job.
	const targetJob = await database().db.transaction(async (tx) => {
		const acquired = await tx.execute<{ locked: boolean }>(
			sql`SELECT pg_try_advisory_xact_lock(4711864) AS locked`,
		);
		if (!acquired.rows[0]?.locked) return null;
		const jobs = await readJobs(tx);
		const now = Date.now();
		let changed = false;
		for (const job of jobs) {
			if (job.status === 'queued' && job.end <= now) {
				job.status = 'expired';
				changed = true;
			}
		}
		const active = jobs.find(
			({ status }) =>
				status === 'dispatching' || status === 'submitting' || status === 'running',
		);
		if (active) {
			if (changed) await writeJobs(tx, jobs);
			return { ...active };
		}
		const queued = jobs.find((item) => item.status === 'queued' && item.start <= now);
		if (queued) {
			queued.status = 'dispatching';
			queued.lastAttempt = now;
			changed = true;
		}
		if (changed) await writeJobs(tx, jobs);
		return null;
	});

	if (!targetJob) return;

	// Phase 2: execute agent RPCs outside the DB transaction and advisory lock.
	const updated: Job = { ...targetJob };
	await advanceJob(updated, Date.now());

	// Phase 3: persist updated job state under a fresh short lock.
	await database().db.transaction(async (tx) => {
		const acquired = await tx.execute<{ locked: boolean }>(
			sql`SELECT pg_try_advisory_xact_lock(4711864) AS locked`,
		);
		if (!acquired.rows[0]?.locked) return;
		const jobs = await readJobs(tx);
		const current = jobs.find((item) => item.id === updated.id);
		if (!current || current.status === 'cancelled') return;
		current.status = updated.status;
		current.detail = updated.detail;
		await writeJobs(tx, jobs);
	});
}

async function advanceJob(job: Job, now: number) {
	try {
		const host = await server(job.serverId);
		const id = crypto.randomUUID();
		const current = (
			await agentQuery(
				host.endpointRef,
				`/api/v1/system/package-jobs/${job.id}`,
				agentStatus,
				id,
			)
		).status;
		if (current !== 'unknown') job.status = current;
		else if (job.status === 'running') job.status = 'interrupted';
		else if (now >= job.end) job.status = 'expired';
		else if (job.status === 'dispatching') job.status = 'submitting';
		else {
			const submitId = crypto.randomUUID();
			await agentQuery(host.endpointRef, '/api/v1/status', agentIdentitySchema, submitId);
			const result = agentStatus.parse(
				await requestAgent(
					host.endpointRef,
					'/api/v1/system/packages',
					submitId,
					process.env,
					12_000,
					{
						body: JSON.stringify({
							id: job.id,
							action: job.action,
							package: job.package,
							deadline: job.end,
						}),
					},
				),
			);
			job.status = result.status === 'unknown' ? 'interrupted' : result.status;
		}
		job.detail = undefined;
	} catch (error) {
		const code = error instanceof ControlError ? error.code : 'internal_error';
		job.detail = code;
		if (
			job.status === 'dispatching' ||
			['unsupported_operation', 'not_found', 'forbidden', 'validation_error'].includes(code)
		)
			job.status = 'failed';
		else if (job.status === 'submitting' && now >= job.end) job.status = 'interrupted';
	}
}
