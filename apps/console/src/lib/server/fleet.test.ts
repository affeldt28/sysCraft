import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentIdentitySchema } from '@syscraft/api-contract';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { agentQuery, requestAgent } from './agent';
import { authenticateOutboundAgent } from './agent-credentials';
import {
	disconnectAgentSession,
	pollTunnelRequest,
	signTunnelPayload,
	submitTunnelReply,
} from './agent-tunnel';
import { closeDatabase, database, initializeDatabase } from './db';
import { agentCredentials, agentEnrollments, dockerResources, operations, user } from './db/schema';
import {
	assignServerToGroup,
	cancelFleetOperation,
	completeAgentEnrollment,
	createEnrollmentToken,
	createFleetOperation,
	createServerGroup,
	deleteServerGroup,
	evaluatePlacement,
	executeFleetOperation,
	fleetOverview,
	getAgentCredentialStatus,
	listEnrollmentTokens,
	recordAgentHeartbeat,
	releasePlacementReservation,
	removeServerFromGroup,
	renameServerGroup,
	reservePlacement,
	revokeAgentCredential,
	revokeEnrollmentToken,
	rotateAgentCredential,
	setServerLabels,
	verifySignedAgentRelease,
} from './fleet';

function signedHeaders(token: string, identity: string, method: string, path: string, body = '') {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = signTunnelPayload(token, identity, method, path, timestamp, body);
	return new Headers({
		authorization: `Bearer ${token}`,
		'x-syscraft-agent-id': identity,
		'x-syscraft-timestamp': timestamp,
		'x-syscraft-signature': signature,
	});
}

it('enrolls two remote agents, enforces credential lifecycle, routes tunnel RPCs, groups, placement, and fleet operations', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-fleet-test-'));
	const previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = join(directory, 'pg');
	process.env.BETTER_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'f'.repeat(64);
	process.env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY = 'release-signing-key-for-isolated-tests-12345';
	delete process.env.DATABASE_URL;

	try {
		await initializeDatabase();
		const { db } = database();
		const adminId = crypto.randomUUID();
		const viewerId = crypto.randomUUID();
		await db.insert(user).values([
			{ id: adminId, name: 'Admin', email: 'admin@example.test', role: 'admin' },
			{ id: viewerId, name: 'Viewer', email: 'viewer@example.test', role: 'user' },
		]);

		// 1. Authorization & Enrollment tokens (hashed at rest, single-use, revocable).
		await expect(
			createEnrollmentToken({ serverName: 'Unauthorized' }, viewerId),
		).rejects.toMatchObject({ code: 'forbidden' });

		const groupA = await createServerGroup(
			{ name: 'Production EU', description: 'Primary EU nodes' },
			adminId,
		);
		await renameServerGroup({ groupId: groupA.id, name: 'Prod EU' }, adminId);

		const revocable = await createEnrollmentToken({ serverName: 'Temp node' }, adminId);
		await revokeEnrollmentToken(revocable.id, adminId);
		await expect(
			completeAgentEnrollment({
				token: revocable.token,
				identity: 'agent-revoked-01',
				hostname: 'temp.internal',
				capabilities: {
					protocolVersion: 'v1',
					agentVersion: '0.1.0',
					docker: true,
					hosting: true,
					proxy: true,
					databases: true,
					backups: true,
					security: true,
					updates: true,
				},
			}),
		).rejects.toMatchObject({ code: 'unauthorized' });

		const tokA = await createEnrollmentToken(
			{
				serverName: 'Node Alpha',
				expectedHostname: 'alpha.internal',
				groupId: groupA.id,
				labels: { environment: 'production', region: 'eu-central', role: 'wordpress' },
			},
			adminId,
		);
		const tokB = await createEnrollmentToken(
			{
				serverName: 'Node Beta',
				labels: { environment: 'staging', region: 'eu-central', storage: 'ssd' },
			},
			adminId,
		);

		// Plaintext enrollment token must NEVER be stored in database rows.
		const storedEnrollments = await db.select().from(agentEnrollments);
		expect(JSON.stringify(storedEnrollments)).not.toContain(tokA.token);
		expect((await listEnrollmentTokens()).length).toBe(3);

		// Reject wrong hostname against expectedHostname.
		await expect(
			completeAgentEnrollment({
				token: tokA.token,
				identity: 'agent-alpha-0001',
				hostname: 'wrong.internal',
				capabilities: {
					protocolVersion: 'v1',
					agentVersion: '0.1.0',
					docker: true,
					hosting: true,
					proxy: true,
					databases: true,
					backups: true,
					security: true,
					updates: true,
				},
			}),
		).rejects.toMatchObject({ code: 'forbidden' });

		const caps = {
			protocolVersion: 'v1',
			agentVersion: '0.1.0',
			docker: true,
			hosting: true,
			proxy: true,
			databases: true,
			backups: true,
			security: true,
			updates: true,
			architecture: 'x86_64',
			os: 'Linux',
		};
		const enrolledA = await completeAgentEnrollment({
			token: tokA.token,
			identity: 'agent-alpha-0001',
			hostname: 'alpha.internal',
			capabilities: caps,
		});
		const enrolledB = await completeAgentEnrollment({
			token: tokB.token,
			identity: 'agent-beta-0002',
			hostname: 'beta.internal',
			capabilities: caps,
		});

		// Single-use enrollment token cannot be reused.
		await expect(
			completeAgentEnrollment({
				token: tokA.token,
				identity: 'agent-alpha-replay',
				hostname: 'alpha.internal',
				capabilities: caps,
			}),
		).rejects.toMatchObject({ code: 'unauthorized' });

		// Credentials encrypted at rest (no plaintext token in DB).
		const credRows = await db.select().from(agentCredentials);
		expect(JSON.stringify(credRows)).not.toContain(enrolledA.token);
		expect(JSON.stringify(credRows)).not.toContain(enrolledB.token);

		// 2. Mutual auth & heartbeat telemetry ingestion.
		const hbBodyA = JSON.stringify({
			identity: enrolledA.identity,
			timestamp: Date.now(),
			capabilities: caps,
			dockerAvailable: true,
			cpuCores: 4,
			cpuPercent: 18,
			memoryPercent: 30,
			diskPercent: 25,
			memoryTotalBytes: 8 * 1024 * 1024 * 1024,
			memoryAvailableBytes: 5 * 1024 * 1024 * 1024,
			diskTotalBytes: 100 * 1024 * 1024 * 1024,
			diskAvailableBytes: 70 * 1024 * 1024 * 1024,
			runningContainers: 3,
		});
		const authA = await authenticateOutboundAgent(
			signedHeaders(
				enrolledA.token,
				enrolledA.identity,
				'POST',
				'/api/agent/heartbeat',
				hbBodyA,
			),
			'POST',
			'/api/agent/heartbeat',
			hbBodyA,
		);
		expect(authA.serverId).toBe(enrolledA.serverId);
		const hbResultA = await recordAgentHeartbeat(
			authA.serverId,
			authA.agentIdentity,
			JSON.parse(hbBodyA),
		);
		expect(hbResultA.connectionState).toBe('Online');

		// Node Beta reports smaller capacity so placement can rank Alpha higher.
		await recordAgentHeartbeat(enrolledB.serverId, enrolledB.identity, {
			identity: enrolledB.identity,
			timestamp: Date.now(),
			capabilities: caps,
			dockerAvailable: true,
			cpuCores: 2,
			memoryTotalBytes: 2 * 1024 * 1024 * 1024,
			memoryAvailableBytes: 1024 * 1024 * 1024,
			diskTotalBytes: 20 * 1024 * 1024 * 1024,
			diskAvailableBytes: 10 * 1024 * 1024 * 1024,
			runningContainers: 1,
		});

		// 3. Outbound reverse-tunnel RPC dispatch (GET status + signed POST databases/probe).
		const pumpAgent = async (serverId: string, identity: string, expectedCalls: number) => {
			for (let i = 0; i < expectedCalls; i++) {
				const env = await pollTunnelRequest(serverId, identity, 2000);
				expect(env).not.toBeNull();
				if (env!.path === '/api/v1/status') {
					submitTunnelReply(serverId, identity, {
						callId: env!.callId,
						status: 200,
						body: JSON.stringify({
							api_version: 'v1',
							status: 'healthy',
							service: 'syscraft-agent',
							version: '0.1.0',
							identity,
						}),
					});
				} else if (env!.path === '/api/v1/agent/update') {
					expect(env!.headers['x-syscraft-capability']).toBeTruthy();
					submitTunnelReply(serverId, identity, {
						callId: env!.callId,
						status: 200,
						body: JSON.stringify({
							status: 'staged_restart_required',
							previousVersion: '0.1.0',
							targetVersion: '0.2.0',
							releaseTag: 'v0.2.0',
							sha256: 'a'.repeat(64),
							binaryPath: '/usr/local/libexec/syscraft/syscraft-agent',
						}),
					});
				} else {
					expect(env!.headers['x-syscraft-capability']).toBeTruthy();
					submitTunnelReply(serverId, identity, {
						callId: env!.callId,
						status: 200,
						body: JSON.stringify({ ok: true, path: env!.path }),
					});
				}
			}
		};

		const pump = pumpAgent(enrolledA.serverId, enrolledA.identity, 2);
		const statusRes = await agentQuery(
			`remote:${enrolledA.serverId}`,
			'/api/v1/status',
			agentIdentitySchema,
			'tunnel-status-1',
		);
		expect(statusRes.identity).toBe(enrolledA.identity);
		const probeRes = await requestAgent(
			`remote:${enrolledA.serverId}`,
			'/api/v1/databases/probe',
			'tunnel-probe-1',
			process.env,
			5000,
			{ body: JSON.stringify({ resource_id: crypto.randomUUID() }) },
		);
		expect(probeRes).toEqual({ ok: true, path: '/api/v1/databases/probe' });
		await pump;

		// 4. Server groups (delete refuses non-empty, succeeds after removal) & labels & fleet overview.
		await expect(deleteServerGroup(groupA.id, adminId)).rejects.toMatchObject({
			code: 'conflict',
		});
		const groupB = await createServerGroup(
			{ name: 'Temporary Group', description: '' },
			adminId,
		);
		await assignServerToGroup(groupB.id, enrolledB.serverId, adminId);
		await expect(deleteServerGroup(groupB.id, adminId)).rejects.toMatchObject({
			code: 'conflict',
		});
		await removeServerFromGroup(groupB.id, enrolledB.serverId, adminId);
		await deleteServerGroup(groupB.id, adminId);

		await setServerLabels(
			enrolledB.serverId,
			{ environment: 'staging', region: 'eu-central', storage: 'ssd' },
			adminId,
		);
		const overview = await fleetOverview();
		// Local server seeded by initializeDatabase coexists with enrolled remote agents without fake metrics.
		expect(overview.totals.servers).toBe(3);
		expect(overview.totals.online).toBe(2);
		expect(overview.totals.unknown).toBe(1);
		expect(overview.totals.cpuReportedServers).toBe(2);
		expect(overview.totals.cpuCores).toBe(6);
		expect(overview.totals.runningContainers).toBe(4);

		const euProd = await fleetOverview({ labelKey: 'environment', labelValue: 'production' });
		expect(euProd.servers).toHaveLength(1);
		expect(euProd.servers[0]?.id).toBe(enrolledA.serverId);

		// 5. Workload placement & transactional capacity reservations.
		const evaluation = await evaluatePlacement({
			mode: 'assisted',
			workloadType: 'wordpress',
			workloadName: 'shop',
			cpuCores: 1.5,
			memoryMib: 768,
			storageMib: 2048,
			labelSelectors: { region: 'eu-central' },
		});
		expect(evaluation.recommendedServerId).toBe(enrolledA.serverId);

		// Reserve almost all CPU on Beta so a second reservation on Beta fails.
		const resB = await reservePlacement(
			{
				mode: 'manual',
				manualServerId: enrolledB.serverId,
				workloadType: 'database',
				workloadName: 'db-1',
				cpuCores: 1.5,
				memoryMib: 512,
				storageMib: 1024,
			},
			adminId,
		);
		await expect(
			reservePlacement(
				{
					mode: 'manual',
					manualServerId: enrolledB.serverId,
					workloadType: 'database',
					workloadName: 'db-2',
					cpuCores: 1.0,
					memoryMib: 256,
					storageMib: 512,
				},
				adminId,
			),
		).rejects.toMatchObject({ code: 'conflict' });
		await releasePlacementReservation(resB.id, adminId);

		// 6. Verified agent release signature check + Fleet parent/child operation partial failure.
		const releasePayload = {
			version: '0.2.0',
			protocolVersion: 'v1' as const,
			architecture: 'x86_64' as const,
			sha256: 'a'.repeat(64),
			releaseTag: 'v0.2.0',
		};
		const validSig = createHmac('sha256', process.env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY!)
			.update(
				`syscraft-agent-release-v1\n${releasePayload.releaseTag}\n${releasePayload.version}\n${releasePayload.protocolVersion}\n${releasePayload.architecture}\n${releasePayload.sha256}`,
			)
			.digest('hex');
		expect(verifySignedAgentRelease({ ...releasePayload, signature: validSig }).version).toBe(
			'0.2.0',
		);
		expect(() =>
			verifySignedAgentRelease({ ...releasePayload, signature: '0'.repeat(64) }),
		).toThrow();

		// Disconnect Node Beta so fleet agent_update succeeds on Alpha and fails on Beta -> PartiallyFailed!
		disconnectAgentSession(enrolledB.serverId);
		const fleetOp = await createFleetOperation(
			{
				type: 'agent_update',
				serverIds: [enrolledA.serverId, enrolledB.serverId],
				rolloutStrategy: 'staggered',
				concurrencyLimit: 2,
				release: { ...releasePayload, signature: validSig },
				idempotencyKey: crypto.randomUUID(),
			},
			adminId,
		);
		const pumpUpdate = pumpAgent(enrolledA.serverId, enrolledA.identity, 3);
		const executed = await executeFleetOperation(fleetOp.id, adminId);
		await pumpUpdate;
		expect(executed.status).toBe('PartiallyFailed');
		expect(executed.targets.find((t) => t.serverId === enrolledA.serverId)?.status).toBe(
			'Succeeded',
		);
		expect(executed.targets.find((t) => t.serverId === enrolledB.serverId)?.status).toBe(
			'Failed',
		);

		// Safe cancellation of pending fleet op.
		const cancelTarget = await createFleetOperation(
			{
				type: 'reconcile_status',
				serverIds: [enrolledA.serverId],
				idempotencyKey: crypto.randomUUID(),
			},
			adminId,
		);
		const cancelled = await cancelFleetOperation(cancelTarget.id, adminId);
		expect(cancelled.status).toBe('Cancelled');
		expect(cancelled.targets[0]?.status).toBe('Cancelled');

		// 7. Credential rotation (overlap window) -> revocation -> re-enrollment.
		const rotated = await rotateAgentCredential(enrolledA.serverId, adminId);
		expect(rotated.tokenFingerprint).not.toBe(enrolledA.tokenFingerprint);
		const credStatus = await getAgentCredentialStatus(enrolledA.serverId);
		expect(credStatus?.status).toBe('rotating');
		// Old token still authenticates during overlap and surfaces pending new token.
		const overlapAuth = await authenticateOutboundAgent(
			signedHeaders(
				enrolledA.token,
				enrolledA.identity,
				'POST',
				'/api/agent/heartbeat',
				hbBodyA,
			),
			'POST',
			'/api/agent/heartbeat',
			hbBodyA,
		);
		expect(overlapAuth.usedPreviousToken).toBe(true);
		expect(overlapAuth.activeToken).not.toBe(enrolledA.token);
		// Switching to new token finalizes rotation and invalidates old token.
		const newAuth = await authenticateOutboundAgent(
			signedHeaders(
				overlapAuth.activeToken,
				enrolledA.identity,
				'POST',
				'/api/agent/heartbeat',
				hbBodyA,
			),
			'POST',
			'/api/agent/heartbeat',
			hbBodyA,
		);
		expect(newAuth.usedPreviousToken).toBe(false);
		await expect(
			authenticateOutboundAgent(
				signedHeaders(
					enrolledA.token,
					enrolledA.identity,
					'POST',
					'/api/agent/heartbeat',
					hbBodyA,
				),
				'POST',
				'/api/agent/heartbeat',
				hbBodyA,
			),
		).rejects.toMatchObject({ code: 'unauthorized' });

		// Revocation immediately blocks auth.
		await revokeAgentCredential(enrolledA.serverId, adminId);
		await expect(
			authenticateOutboundAgent(
				signedHeaders(
					overlapAuth.activeToken,
					enrolledA.identity,
					'POST',
					'/api/agent/heartbeat',
					hbBodyA,
				),
				'POST',
				'/api/agent/heartbeat',
				hbBodyA,
			),
		).rejects.toMatchObject({ code: 'unauthorized' });

		// Re-enrollment replaces lost agent identity cleanly on the same server record.
		const reEnrollTok = await createEnrollmentToken(
			{ serverName: 'Node Alpha', reEnrollServerId: enrolledA.serverId },
			adminId,
		);
		const reEnrolled = await completeAgentEnrollment({
			token: reEnrollTok.token,
			identity: 'agent-alpha-replacement',
			hostname: 'alpha.internal',
			capabilities: caps,
		});
		expect(reEnrolled.serverId).toBe(enrolledA.serverId);

		// 8. Reconnection reconciles stale running operations conservatively (manualIntervention=true).
		const resId = crypto.randomUUID();
		await db.insert(dockerResources).values({
			id: resId,
			serverId: enrolledA.serverId,
			serverIdentity: reEnrolled.identity,
			projectId: enrolledA.serverId,
			kind: 'container',
			name: 'stale-op-target',
		});
		const opId = crypto.randomUUID();
		await db.insert(operations).values({
			id: opId,
			type: 'container_restart',
			resourceType: 'container',
			resourceId: resId,
			serverId: enrolledA.serverId,
			requestedBy: adminId,
			status: 'Running',
			idempotencyKey: crypto.randomUUID(),
			fingerprint: 'fp',
			startedAt: new Date(Date.now() - 20 * 60 * 1000),
		});
		disconnectAgentSession(enrolledA.serverId);
		const reconnect = await recordAgentHeartbeat(enrolledA.serverId, reEnrolled.identity, {
			identity: reEnrolled.identity,
			timestamp: Date.now(),
			capabilities: caps,
			dockerAvailable: true,
		});
		expect(reconnect.reconciledOperations).toBe(1);
		const [reconciledOp] = await db.select().from(operations).where(eq(operations.id, opId));
		expect(reconciledOp?.manualIntervention).toBe(true);
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 25000);
