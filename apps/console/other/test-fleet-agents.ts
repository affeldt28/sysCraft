import { strict as assert } from 'node:assert';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
	agentIdentitySchema,
	proxyObservationSchema,
	securityObservationSchema,
	systemInfoSchema,
	systemMetricsSchema,
} from '@syscraft/api-contract';
import { agentQuery } from '../src/lib/server/agent';
import { authenticateOutboundAgent } from '../src/lib/server/agent-credentials';
import { pollTunnelRequest, submitTunnelReply } from '../src/lib/server/agent-tunnel';
import { closeDatabase, database, initializeDatabase } from '../src/lib/server/db';
import { user } from '../src/lib/server/db/schema';
import {
	assignServerToGroup,
	completeAgentEnrollment,
	createEnrollmentToken,
	createFleetOperation,
	createServerGroup,
	evaluatePlacement,
	executeFleetOperation,
	fleetOverview,
	getAgentCredentialStatus,
	recordAgentHeartbeat,
	revokeAgentCredential,
	rotateAgentCredential,
	setServerLabels,
} from '../src/lib/server/fleet';

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
	return new Promise((resolveBody, reject) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));
		req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}

function toHeaders(req: import('node:http').IncomingMessage): Headers {
	const h = new Headers();
	for (const [k, v] of Object.entries(req.headers)) {
		if (typeof v === 'string') h.set(k, v);
		else if (Array.isArray(v)) h.set(k, v.join(', '));
	}
	return h;
}

async function waitFor<T>(
	fn: () => Promise<T | null>,
	label: string,
	timeoutMs = 30000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let lastErr: unknown = null;
	while (Date.now() < deadline) {
		try {
			const val = await fn();
			if (val !== null) return val;
		} catch (err) {
			lastErr = err;
		}
		await new Promise((r) => setTimeout(r, 300));
	}
	throw new Error(`Timed out waiting for ${label}: ${String(lastErr)}`);
}

const directory = await mkdtemp(join(tmpdir(), 'syscraft-multi-agent-'));
const children: ChildProcess[] = [];

process.env.SYSCRAFT_DEV_MANAGED = '1';
process.env.SYSCRAFT_DEV_DATABASE = join(directory, 'pg');
process.env.BETTER_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'e'.repeat(64);
delete process.env.DATABASE_URL;

const repoRoot = resolve(import.meta.dirname, '../../..');
const agentBin = join(repoRoot, 'target/debug/syscraft-agent');
assert.ok(existsSync(agentBin), `Expected compiled Rust agent binary at ${agentBin}`);

const server = createServer(async (req, res) => {
	const url = req.url ?? '/';
	const method = req.method ?? 'GET';
	try {
		if (method === 'POST' && url === '/api/agent/enroll') {
			const body = await readBody(req);
			const result = await completeAgentEnrollment(JSON.parse(body));
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify(result));
			return;
		}
		if (method === 'POST' && url === '/api/agent/heartbeat') {
			const body = await readBody(req);
			const agent = await authenticateOutboundAgent(toHeaders(req), 'POST', url, body);
			const result = await recordAgentHeartbeat(
				agent.serverId,
				agent.agentIdentity,
				JSON.parse(body),
				agent.rotating && agent.usedPreviousToken
					? { pendingToken: agent.activeToken, expiresAt: agent.expiresAt }
					: undefined,
			);
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify(result));
			return;
		}
		if (method === 'GET' && url === '/api/agent/tunnel') {
			const agent = await authenticateOutboundAgent(toHeaders(req), 'GET', url, '');
			const envelope = await pollTunnelRequest(agent.serverId, agent.agentIdentity, 2000);
			if (!envelope) {
				res.writeHead(204);
				res.end();
				return;
			}
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify(envelope));
			return;
		}
		if (method === 'POST' && url === '/api/agent/tunnel') {
			const body = await readBody(req);
			const agent = await authenticateOutboundAgent(toHeaders(req), 'POST', url, body);
			const accepted = submitTunnelReply(
				agent.serverId,
				agent.agentIdentity,
				JSON.parse(body),
			);
			res.writeHead(accepted ? 200 : 404, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ accepted }));
			return;
		}
		res.writeHead(404);
		res.end();
	} catch (error) {
		res.writeHead(401, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ error: { code: (error as { code?: string })?.code ?? 'error' } }));
	}
});

function spawnAgent(name: string, envExtra: Record<string, string>) {
	const dir = join(directory, name);
	const child = spawn(agentBin, [], {
		env: {
			...process.env,
			SYSCRAFT_AGENT_SOCKET: join(dir, 'run/agent.sock'),
			SYSCRAFT_AGENT_STATE: join(dir, 'state/operations.json'),
			SYSCRAFT_AGENT_CREDENTIALS: join(dir, 'state/remote-credentials.json'),
			SYSCRAFT_AGENT_TOKEN: name === 'alpha' ? '1'.repeat(64) : '2'.repeat(64),
			SYSCRAFT_AGENT_ID: `syscraft-agent-${name}-001`,
			SYSCRAFT_HEARTBEAT_INTERVAL_SECS: '1',
			RUST_LOG: 'warn',
			...envExtra,
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	children.push(child);
	return { child, dir };
}

try {
	await initializeDatabase();
	const { db } = database();
	const adminId = crypto.randomUUID();
	await db.insert(user).values({
		id: adminId,
		name: 'Fleet Admin',
		email: 'fleet-admin@example.test',
		role: 'admin',
	});

	await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
	const port = (server.address() as import('node:net').AddressInfo).port;
	const baseUrl = `http://127.0.0.1:${port}`;

	const group = await createServerGroup(
		{ name: 'Multi-Agent Fleet', description: 'CI fleet' },
		adminId,
	);
	const tokAlpha = await createEnrollmentToken(
		{
			serverName: 'Agent Alpha',
			groupId: group.id,
			labels: { environment: 'staging', region: 'eu-central', role: 'wordpress' },
		},
		adminId,
	);
	const tokBeta = await createEnrollmentToken(
		{
			serverName: 'Agent Beta',
			labels: { environment: 'staging', region: 'us-east', storage: 'ssd' },
		},
		adminId,
	);

	// Launch two completely independent real Rust agent processes.
	const alpha = spawnAgent('alpha', {
		SYSCRAFT_CONTROL_PLANE_URL: baseUrl,
		SYSCRAFT_ENROLLMENT_TOKEN: tokAlpha.token,
	});
	const beta = spawnAgent('beta', {
		SYSCRAFT_CONTROL_PLANE_URL: baseUrl,
		SYSCRAFT_ENROLLMENT_TOKEN: tokBeta.token,
	});

	// Wait for both real Rust agents to enroll and send heartbeats.
	const overview = await waitFor(async () => {
		const snap = await fleetOverview();
		const a = snap.servers.find(
			(s) => s.name === 'Agent Alpha' && s.connectionState !== 'Unknown',
		);
		const b = snap.servers.find(
			(s) => s.name === 'Agent Beta' && s.connectionState !== 'Unknown',
		);
		return a && b ? { snap, a, b } : null;
	}, 'both Rust agents to enroll and report heartbeats');

	assert.equal(overview.a.transportMode, 'outbound');
	assert.equal(overview.b.transportMode, 'outbound');
	assert.notEqual(overview.a.agentIdentity, overview.b.agentIdentity);

	// Verify 0600 permissions on persisted agent credentials files.
	const alphaCredMode =
		(await stat(join(alpha.dir, 'state/remote-credentials.json'))).mode & 0o777;
	const betaCredMode = (await stat(join(beta.dir, 'state/remote-credentials.json'))).mode & 0o777;
	assert.equal(alphaCredMode, 0o600);
	assert.equal(betaCredMode, 0o600);

	// Wait for Agent Alpha's monitor sampler (2s initial sample) to become ready.
	const infoA = await waitFor(
		() =>
			agentQuery(
				`remote:${overview.a.id}`,
				'/api/v1/system/info',
				systemInfoSchema,
				'acc-info-a',
			),
		'Agent Alpha initial system info sample',
	);
	// Verify real live RPC queries over the outbound reverse tunnel to BOTH Rust agents.
	const [statusA, metricsA, proxyA, secA, statusB] = await Promise.all([
		agentQuery(
			`remote:${overview.a.id}`,
			'/api/v1/status',
			agentIdentitySchema,
			'acc-status-a',
		),
		agentQuery(
			`remote:${overview.a.id}`,
			'/api/v1/system/metrics',
			systemMetricsSchema,
			'acc-metrics-a',
		),
		agentQuery(
			`remote:${overview.a.id}`,
			`/api/v1/proxy/${overview.a.id}`,
			proxyObservationSchema,
			'acc-proxy-a',
		),
		agentQuery(
			`remote:${overview.a.id}`,
			'/api/v1/security',
			securityObservationSchema,
			'acc-sec-a',
		),
		agentQuery(
			`remote:${overview.b.id}`,
			'/api/v1/status',
			agentIdentitySchema,
			'acc-status-b',
		),
	]);
	assert.equal(statusA.identity, 'syscraft-agent-alpha-001');
	assert.equal(statusB.identity, 'syscraft-agent-beta-001');
	assert.ok(infoA.logical_cpus >= 1);
	assert.ok(metricsA.timestamp > 0);
	assert.equal(proxyA.status, 'not_installed');
	assert.ok(['available', 'unavailable'].includes(secA.discovery));

	// Verify local Unix socket still works simultaneously on Agent Alpha!
	const localEnv = {
		SYSCRAFT_AGENT_SOCKET: join(alpha.dir, 'run/agent.sock'),
		SYSCRAFT_AGENT_TOKEN: '1'.repeat(64),
		SYSCRAFT_AGENT_ID: 'syscraft-agent-alpha-001',
	};
	const unixStatus = await agentQuery(
		'local',
		'/api/v1/status',
		agentIdentitySchema,
		'acc-unix',
		localEnv,
	);
	assert.equal(unixStatus.identity, 'syscraft-agent-alpha-001');

	// Verify server grouping, labeling, and assisted placement across the two real agents.
	await assignServerToGroup(group.id, overview.b.id, adminId);
	await setServerLabels(
		overview.b.id,
		{ environment: 'staging', region: 'us-east', storage: 'ssd' },
		adminId,
	);
	const placement = await evaluatePlacement({
		mode: 'assisted',
		workloadType: 'wordpress',
		workloadName: 'fleet-wp',
		cpuCores: 0.5,
		memoryMib: 64,
		storageMib: 0,
		labelSelectors: { region: 'eu-central' },
	});
	assert.equal(placement.candidates.filter((c) => c.serverId === overview.a.id).length, 1);

	// Verify parent/child fleet operation across both real agents succeeds cleanly.
	const fleetOpAll = await createFleetOperation(
		{
			type: 'proxy_check',
			serverIds: [overview.a.id, overview.b.id],
			rolloutStrategy: 'parallel',
			concurrencyLimit: 2,
			idempotencyKey: crypto.randomUUID(),
		},
		adminId,
	);
	const allResult = await executeFleetOperation(fleetOpAll.id, adminId);
	assert.equal(allResult.status, 'Succeeded');
	assert.equal(allResult.targets.filter((t) => t.status === 'Succeeded').length, 2);

	// Verify live reconnection of Agent Beta from persisted credentials (no enrollment token!).
	beta.child.kill('SIGTERM');
	await new Promise((r) => setTimeout(r, 800));
	spawnAgent('beta', { SYSCRAFT_CONTROL_PLANE_URL: baseUrl });
	await waitFor(async () => {
		const res = await agentQuery(
			`remote:${overview.b.id}`,
			'/api/v1/status',
			agentIdentitySchema,
			'acc-reconnect-b',
		);
		return res.identity === 'syscraft-agent-beta-001' ? res : null;
	}, 'Agent Beta to reconnect using persisted credentials');

	// Verify live credential rotation pickup (rotating -> active) and revocation + PartiallyFailed fleet op!
	await rotateAgentCredential(overview.a.id, adminId);
	await waitFor(async () => {
		const st = await getAgentCredentialStatus(overview.a.id);
		return st?.status === 'active' ? st : null;
	}, 'Agent Alpha to apply rotated credential via heartbeat');
	await revokeAgentCredential(overview.b.id, adminId);
	const fleetOpPartial = await createFleetOperation(
		{
			type: 'proxy_check',
			serverIds: [overview.a.id, overview.b.id],
			rolloutStrategy: 'staggered',
			concurrencyLimit: 1,
			idempotencyKey: crypto.randomUUID(),
		},
		adminId,
	);
	const partialResult = await executeFleetOperation(fleetOpPartial.id, adminId);
	assert.equal(partialResult.status, 'PartiallyFailed');
	assert.equal(
		partialResult.targets.find((t) => t.serverId === overview.a.id)?.status,
		'Succeeded',
	);
	assert.equal(partialResult.targets.find((t) => t.serverId === overview.b.id)?.status, 'Failed');

	// Verify real signed agent_update binary staging & verification over the outbound tunnel on Alpha.
	const alphaBinCopy = join(alpha.dir, 'bin/syscraft-agent');
	await import('node:fs/promises').then((fs) =>
		fs.mkdir(join(alpha.dir, 'bin'), { recursive: true }),
	);
	await copyFile(agentBin, alphaBinCopy);
	alpha.child.kill('SIGTERM');
	await new Promise((r) => setTimeout(r, 800));
	spawnAgent('alpha', {
		SYSCRAFT_CONTROL_PLANE_URL: baseUrl,
		SYSCRAFT_AGENT_BINARY_PATH: alphaBinCopy,
		SYSCRAFT_AGENT_UPDATE_ALLOW_LOCAL: '1',
	});
	await waitFor(async () => {
		const res = await agentQuery(
			`remote:${overview.a.id}`,
			'/api/v1/status',
			agentIdentitySchema,
			'acc-upd-ready',
		);
		return res.identity === 'syscraft-agent-alpha-001' ? res : null;
	}, 'Agent Alpha to reconnect with writable binary path');

	const pkgVersion = JSON.parse(await readFile(join(repoRoot, 'version.json'), 'utf8'))
		.version as string;
	const binHash = createHash('sha256')
		.update(await readFile(agentBin))
		.digest('hex');
	const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
	const releaseTag = `v${pkgVersion}`;
	const signingKey = 'fleet-test-release-signing-key-32chars';
	process.env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY = signingKey;
	const sig = createHmac('sha256', signingKey)
		.update(`syscraft-agent-release-v1\n${releaseTag}\n${pkgVersion}\nv1\n${arch}\n${binHash}`)
		.digest('hex');
	const updateOp = await createFleetOperation(
		{
			type: 'agent_update',
			serverIds: [overview.a.id],
			rolloutStrategy: 'staggered',
			concurrencyLimit: 1,
			release: {
				version: pkgVersion,
				protocolVersion: 'v1',
				architecture: arch,
				sha256: binHash,
				signature: sig,
				releaseTag,
				downloadUrl: `file://${agentBin}`,
			},
			idempotencyKey: crypto.randomUUID(),
		},
		adminId,
	);
	const updateResult = await executeFleetOperation(updateOp.id, adminId);
	assert.equal(updateResult.status, 'Succeeded', JSON.stringify(updateResult));
	assert.ok(existsSync(`${alphaBinCopy}.previous`), 'Expected .previous backup binary');

	process.stdout.write(
		'Multi-agent fleet acceptance PASSED: 2 live Rust agents enrolled, heartbeated, tunnel-queried, reconnected, rotated, revoked, updated, and verified.\n',
	);
} finally {
	for (const child of children) {
		try {
			child.kill('SIGTERM');
		} catch {
			/* Process may already have exited. */
		}
	}
	server.closeAllConnections();
	await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
	await closeDatabase();
	await rm(directory, { recursive: true, force: true });
}
