import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function percentile(sorted: number[], p: number): number {
	if (sorted.length === 0) return 0;
	const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
	return Number(sorted[idx]!.toFixed(2));
}

function summarizeLatencies(samples: number[]) {
	const sorted = [...samples].sort((a, b) => a - b);
	return {
		count: sorted.length,
		minMs: Number((sorted[0] ?? 0).toFixed(2)),
		p50Ms: percentile(sorted, 0.5),
		p95Ms: percentile(sorted, 0.95),
		p99Ms: percentile(sorted, 0.99),
		maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
	};
}

function readProcessRssBytes(pid: number): number | null {
	try {
		const status = readFileSync(`/proc/${pid}/status`, 'utf8');
		const match = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
		return match ? Number(match[1]) * 1024 : null;
	} catch {
		return null;
	}
}

function unixGet(
	socketPath: string,
	path: string,
	token?: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolveReq, rejectReq) => {
		const req = httpRequest(
			{
				socketPath,
				path,
				method: 'GET',
				headers: token ? { authorization: `Bearer ${token}` } : {},
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () =>
					resolveReq({
						status: res.statusCode ?? 500,
						body: Buffer.concat(chunks).toString('utf8'),
					}),
				);
			},
		);
		req.on('error', rejectReq);
		req.end();
	});
}

const repoRoot = resolve(import.meta.dirname, '../..');
const tempDir = await mkdtemp(join(tmpdir(), 'syscraft-perf-'));
const agentBinCandidates = [
	join(repoRoot, 'target/release/syscraft-agent'),
	join(repoRoot, 'target/debug/syscraft-agent'),
];
const agentBin = agentBinCandidates.find((p) => existsSync(p));
if (!agentBin) {
	throw new Error('Compile syscraft-agent before running perf-baseline.ts');
}

const token = 'a'.repeat(64);
const agentSocket = join(tempDir, 'run/agent.sock');
const agentState = join(tempDir, 'state/operations.json');

const agentStartedAt = performance.now();
const agentProc = spawn(agentBin, [], {
	env: {
		...process.env,
		SYSCRAFT_AGENT_SOCKET: agentSocket,
		SYSCRAFT_AGENT_STATE: agentState,
		SYSCRAFT_AGENT_TOKEN: token,
		SYSCRAFT_AGENT_ID: 'syscraft-perf-agent',
		RUST_LOG: 'warn',
	},
	stdio: ['ignore', 'pipe', 'pipe'],
});

try {
	// 1. Measure Rust agent startup to /ready 200.
	let agentReadyMs = 0;
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		try {
			const res = await unixGet(agentSocket, '/ready');
			if (res.status === 200) {
				agentReadyMs = Number((performance.now() - agentStartedAt).toFixed(2));
				break;
			}
		} catch {
			// Socket initializing.
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	if (!agentReadyMs) throw new Error('Agent failed to reach /ready');

	const agentIdleRssBytes = agentProc.pid ? readProcessRssBytes(agentProc.pid) : null;

	// 2. Measure 100 agent RPCs (/api/v1/status and /api/v1/system/metrics).
	const statusLatencies: number[] = [];
	const metricsLatencies: number[] = [];
	for (let i = 0; i < 100; i++) {
		const t0 = performance.now();
		const s = await unixGet(agentSocket, '/api/v1/status', token);
		if (s.status !== 200) throw new Error(`Unexpected status ${s.status}`);
		statusLatencies.push(performance.now() - t0);

		const t1 = performance.now();
		const m = await unixGet(agentSocket, '/api/v1/system/metrics', token);
		if (m.status !== 200) throw new Error(`Unexpected metrics status ${m.status}`);
		metricsLatencies.push(performance.now() - t1);
	}
	const agentPostRpcRssBytes = agentProc.pid ? readProcessRssBytes(agentProc.pid) : null;

	// 3. Measure Control Plane DB + query scale scenarios.
	process.chdir(join(repoRoot, 'apps/console'));
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = join(tempDir, 'pg');
	process.env.BETTER_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
	delete process.env.DATABASE_URL;

	const { closeDatabase, database, initializeDatabase } = await import(
		'../../apps/console/src/lib/server/db'
	);
	const { stopWorker } = await import('../../apps/console/src/lib/server/operations');
	const { dockerResources, fleetOperations, fleetOperationTargets, servers, user, websites } =
		await import('../../apps/console/src/lib/server/db/schema');
	const { fleetOverview, listFleetOperations } = await import(
		'../../apps/console/src/lib/server/fleet'
	);
	const { listDatabaseInstances } = await import('../../apps/console/src/lib/server/databases');

	const dbInitStart = performance.now();
	await initializeDatabase();
	const dbInitMs = Number((performance.now() - dbInitStart).toFixed(2));
	const { db } = database();
	const adminId = crypto.randomUUID();
	await db.insert(user).values({
		id: adminId,
		name: 'Perf Admin',
		email: 'perf@example.test',
		role: 'admin',
	});

	const scaleResults: Record<string, unknown> = {};
	const seededServers: string[] = [];

	async function ensureServers(targetCount: number) {
		while (seededServers.length < targetCount) {
			const id = crypto.randomUUID();
			const idx = seededServers.length + 1;
			await db.insert(servers).values({
				id,
				name: `Perf Node ${idx}`,
				hostname: `node-${idx}.internal`,
				endpointRef: `remote:${id}`,
				transportMode: 'outbound',
				agentIdentity: `perf-agent-${idx}`,
				protocolVersion: 'v1',
				agentVersion: '1.0.0-rc.1',
				status: 'Connected',
				connectionState: 'Online',
				dockerAvailable: true,
				cpuCores: 8,
				memoryTotalBytes: 16 * 1024 ** 3,
				memoryAvailableBytes: 10 * 1024 ** 3,
				diskTotalBytes: 200 * 1024 ** 3,
				diskAvailableBytes: 140 * 1024 ** 3,
				runningContainers: 10,
				lastConnectedAt: new Date(),
				lastHeartbeatAt: new Date(),
			});
			seededServers.push(id);
		}
	}

	for (const count of [1, 5, 10]) {
		await ensureServers(count);
		const samples: number[] = [];
		for (let i = 0; i < 10; i++) {
			const t = performance.now();
			const ov = await fleetOverview();
			samples.push(performance.now() - t);
			if (ov.totals.servers < count) throw new Error('Missing seeded servers');
		}
		scaleResults[`servers_${count}`] = summarizeLatencies(samples);
	}

	// Seed 50 websites + 100 managed containers + 25 fleet ops across the 10 servers.
	for (let i = 0; i < 50; i++) {
		const serverId = seededServers[i % seededServers.length]!;
		const resId = crypto.randomUUID();
		await db.insert(dockerResources).values({
			id: resId,
			serverId,
			serverIdentity: 'perf-agent',
			projectId: resId,
			kind: 'container',
			dockerId: `site-${i}-${'0'.repeat(50)}`.slice(0, 64),
			name: `site-${i}`,
		});
		await db.insert(websites).values({
			id: resId,
			name: `site-${i}`,
			title: `Site ${i}`,
			primaryDomain: `site-${i}.example.test`,
			serverId,
			runtime: {
				type: 'wordpress',
				phpVersion: '8.4',
				memoryMib: 512,
				cpuCores: 1,
				restartPolicy: 'unless-stopped',
			},
			createdBy: adminId,
			encryptedSecrets: 'perf-placeholder',
			creationKey: `key-${i}`,
			creationFingerprint: `fp-${i}`,
		});
	}
	for (let i = 0; i < 100; i++) {
		const serverId = seededServers[i % seededServers.length]!;
		const resId = crypto.randomUUID();
		await db.insert(dockerResources).values({
			id: resId,
			serverId,
			serverIdentity: 'perf-agent',
			projectId: resId,
			kind: 'container',
			dockerId: `cnt-${i}-${'0'.repeat(50)}`.slice(0, 64),
			name: `container-${i}`,
		});
	}
	for (let i = 0; i < 25; i++) {
		const opId = crypto.randomUUID();
		await db.insert(fleetOperations).values({
			id: opId,
			type: 'reconcile_status',
			status: 'Succeeded',
			concurrencyLimit: 2,
			rolloutStrategy: 'staggered',
			requestedBy: adminId,
			idempotencyKey: crypto.randomUUID(),
		});
		await db.insert(fleetOperationTargets).values(
			seededServers.slice(0, 4).map((serverId, idx) => ({
				id: crypto.randomUUID(),
				fleetOperationId: opId,
				serverId,
				orderIndex: idx,
				status: 'Succeeded',
			})),
		);
	}

	const rssBeforePoll = process.memoryUsage().rss;
	const fullFleetSamples: number[] = [];
	const fleetOpsSamples: number[] = [];
	const dbListSamples: number[] = [];
	for (let i = 0; i < 20; i++) {
		const t0 = performance.now();
		await fleetOverview();
		fullFleetSamples.push(performance.now() - t0);

		const t1 = performance.now();
		await listFleetOperations();
		fleetOpsSamples.push(performance.now() - t1);

		const t2 = performance.now();
		await listDatabaseInstances();
		dbListSamples.push(performance.now() - t2);
	}
	const rssAfterPoll = process.memoryUsage().rss;
	await stopWorker();
	await closeDatabase();

	const report = {
		agentBinary: agentBin,
		agentStartupReadyMs: agentReadyMs,
		agentIdleRssMiB: agentIdleRssBytes
			? Number((agentIdleRssBytes / (1024 * 1024)).toFixed(2))
			: null,
		agentPostRpcRssMiB: agentPostRpcRssBytes
			? Number((agentPostRpcRssBytes / (1024 * 1024)).toFixed(2))
			: null,
		agentStatusRpc: summarizeLatencies(statusLatencies),
		agentMetricsRpc: summarizeLatencies(metricsLatencies),
		controlPlaneDbInitMs: dbInitMs,
		scaleFleetOverview: scaleResults,
		scale50Websites100ContainersFleetOverview: summarizeLatencies(fullFleetSamples),
		scale25FleetOpsList: summarizeLatencies(fleetOpsSamples),
		scaleDatabaseInstancesList: summarizeLatencies(dbListSamples),
		controlPlaneRssDeltaMiB: Number(
			((rssAfterPoll - rssBeforePoll) / (1024 * 1024)).toFixed(2),
		),
	};
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
	agentProc.kill('SIGTERM');
	await rm(tempDir, { recursive: true, force: true });
}
