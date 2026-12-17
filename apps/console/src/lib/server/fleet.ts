import '@tanstack/react-start/server-only';
import {
	createHmac,
	createPublicKey,
	timingSafeEqual,
	verify as verifySignature,
} from 'node:crypto';
import {
	type AgentCapabilities,
	agentEnrollRequestSchema,
	agentHeartbeatSchema,
	agentIdentitySchema,
	checkAgentCompatibility,
	enrollmentTokenCreateSchema,
	type FleetOperationCreate,
	fleetOperationCreateSchema,
	placementRequestSchema,
	type ServerConnectionState,
	SYSCRAFT_COMPATIBILITY,
	serverGroupCreateSchema,
	serverGroupRenameSchema,
	serverLabelsSchema,
	type VerifiedAgentRelease,
	verifiedAgentReleaseSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { agentQuery, invalidateAgentIdentityCache, requestAgent } from './agent';
import {
	encryptAgentToken,
	generateSecretToken,
	hashEnrollmentToken,
	tokenFingerprint,
} from './agent-credentials';
import { disconnectAgentSession, isAgentConnected, registerAgentSession } from './agent-tunnel';
import { database } from './db';
import {
	agentCredentials,
	agentEnrollments,
	auditEvents,
	backupRepositories,
	databaseInstances,
	fleetOperations,
	fleetOperationTargets,
	operations,
	placementReservations,
	securityInstallations,
	serverGroupMembers,
	serverGroups,
	serverLabels,
	servers,
	snapshots,
	user,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { audit, pollServer, pruneExpiredSnapshots } from './infrastructure';

const SUPPORTED_PROTOCOL_VERSION = SYSCRAFT_COMPATIBILITY.protocolVersion;
const CREDENTIAL_LIFETIME_DAYS = 90;
const CREDENTIAL_ROTATION_OVERLAP_MS = 30 * 60 * 1000;
const STALE_HEARTBEAT_MS = 2 * 60 * 1000;
const OFFLINE_HEARTBEAT_MS = 5 * 60 * 1000;
const PLACEMENT_RESERVATION_TTL_MS = 10 * 60 * 1000;

async function requireAdminActor(actor: string) {
	const [row] = await database().db.select().from(user).where(eq(user.id, actor));
	if (!row || row.disabled || row.role !== 'admin') throw new ControlError('forbidden');
	return row;
}

export function deriveConnectionState(
	row: typeof servers.$inferSelect,
	now = new Date(),
): ServerConnectionState {
	const lastBeat = row.lastHeartbeatAt ?? row.lastConnectedAt;
	if (row.transportMode === 'outbound') {
		const live = isAgentConnected(row.id);
		if (!lastBeat) return live ? 'Online' : 'Unknown';
		const age = now.getTime() - lastBeat.getTime();
		if (age > OFFLINE_HEARTBEAT_MS && !live) return 'Offline';
		if (age > STALE_HEARTBEAT_MS) return 'Stale';
		if (
			row.dockerAvailable === false ||
			!checkAgentCompatibility(row.protocolVersion, row.agentVersion).compatible
		) {
			return 'Degraded';
		}
		return live ? 'Online' : 'Stale';
	}
	if (row.status === 'Connected') {
		if (!lastBeat) return 'Online';
		const age = now.getTime() - lastBeat.getTime();
		if (age > OFFLINE_HEARTBEAT_MS) return 'Stale';
		if (row.dockerAvailable === false) return 'Degraded';
		return 'Online';
	}
	if (!lastBeat) return 'Unknown';
	return 'Offline';
}

export function protocolCompatible(
	version: string | null | undefined,
	agentVersion: string | null | undefined = SYSCRAFT_COMPATIBILITY.minAgentVersion,
): boolean {
	return checkAgentCompatibility(version, agentVersion).compatible;
}

// ── Secure Agent Enrollment (Section 28) ────────────────────────────────────

export async function createEnrollmentToken(value: unknown, actor: string) {
	await requireAdminActor(actor);
	const input = enrollmentTokenCreateSchema.parse(value);
	const plaintext = generateSecretToken();
	const tokenHash = hashEnrollmentToken(plaintext);
	const id = crypto.randomUUID();
	const expiresAt = new Date(Date.now() + input.expiresMinutes * 60 * 1000);

	await database().db.transaction(async (tx) => {
		if (input.groupId) {
			const [group] = await tx
				.select({ id: serverGroups.id })
				.from(serverGroups)
				.where(eq(serverGroups.id, input.groupId));
			if (!group) throw new ControlError('not_found');
		}
		if (input.reEnrollServerId) {
			const [existingServer] = await tx
				.select({ id: servers.id })
				.from(servers)
				.where(eq(servers.id, input.reEnrollServerId));
			if (!existingServer) throw new ControlError('not_found');
		}
		await tx.insert(agentEnrollments).values({
			id,
			tokenHash,
			serverName: input.serverName,
			expectedHostname: input.expectedHostname ?? null,
			groupId: input.groupId ?? null,
			labels: input.labels,
			scopes: input.reEnrollServerId ? ['enroll', 're_enroll'] : ['enroll'],
			reEnrollServerId: input.reEnrollServerId ?? null,
			createdBy: actor,
			expiresAt,
		});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'agent.enrollment.create',
			resourceType: 'agent_enrollment',
			resourceId: id,
			result: 'Success',
			metadata: {
				serverName: input.serverName,
				expiresMinutes: input.expiresMinutes,
				reEnroll: Boolean(input.reEnrollServerId),
			},
		});
	});

	return {
		id,
		token: plaintext,
		serverName: input.serverName,
		expiresAt: expiresAt.toISOString(),
		reEnrollServerId: input.reEnrollServerId ?? null,
	};
}

export async function listEnrollmentTokens() {
	const rows = await database()
		.db.select({
			id: agentEnrollments.id,
			serverName: agentEnrollments.serverName,
			expectedHostname: agentEnrollments.expectedHostname,
			groupId: agentEnrollments.groupId,
			labels: agentEnrollments.labels,
			reEnrollServerId: agentEnrollments.reEnrollServerId,
			expiresAt: agentEnrollments.expiresAt,
			usedAt: agentEnrollments.usedAt,
			revokedAt: agentEnrollments.revokedAt,
			serverId: agentEnrollments.serverId,
			createdAt: agentEnrollments.createdAt,
		})
		.from(agentEnrollments)
		.orderBy(desc(agentEnrollments.createdAt))
		.limit(50);
	const now = new Date();
	return rows.map((row) => ({
		...row,
		status: row.revokedAt
			? ('revoked' as const)
			: row.usedAt
				? ('used' as const)
				: row.expiresAt <= now
					? ('expired' as const)
					: ('active' as const),
		expiresAt: row.expiresAt.toISOString(),
		usedAt: row.usedAt?.toISOString() ?? null,
		revokedAt: row.revokedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	}));
}

export async function revokeEnrollmentToken(id: string, actor: string) {
	await requireAdminActor(actor);
	const now = new Date();
	const updated = await database()
		.db.update(agentEnrollments)
		.set({ revokedAt: now })
		.where(
			and(
				eq(agentEnrollments.id, id),
				isNull(agentEnrollments.usedAt),
				isNull(agentEnrollments.revokedAt),
			),
		)
		.returning();
	if (!updated.length) throw new ControlError('conflict');
	await audit(actor, 'agent.enrollment.revoke', 'agent_enrollment', id, 'Success');
	return { id, revokedAt: now.toISOString() };
}

export async function completeAgentEnrollment(value: unknown, env = process.env) {
	const input = agentEnrollRequestSchema.parse(value);
	const compatibility = checkAgentCompatibility(
		input.capabilities.protocolVersion,
		input.capabilities.agentVersion,
	);
	if (!compatibility.compatible) {
		throw new ControlError('unsupported_operation');
	}
	const tokenHash = hashEnrollmentToken(input.token);
	const issuedToken = generateSecretToken();
	const now = new Date();
	const expiresAt = new Date(now.getTime() + CREDENTIAL_LIFETIME_DAYS * 86_400_000);

	const enrolled = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711830)`);
		const [enrollment] = await tx
			.select()
			.from(agentEnrollments)
			.where(eq(agentEnrollments.tokenHash, tokenHash))
			.for('update');
		if (
			!enrollment ||
			enrollment.usedAt ||
			enrollment.revokedAt ||
			enrollment.expiresAt <= now
		) {
			throw new ControlError('unauthorized');
		}
		if (
			enrollment.expectedHostname &&
			enrollment.expectedHostname.toLowerCase() !== input.hostname.toLowerCase()
		) {
			throw new ControlError('forbidden');
		}

		// Ensure no other active server already claims this cryptographic identity.
		const [existingIdentity] = await tx
			.select({ id: servers.id })
			.from(servers)
			.where(eq(servers.agentIdentity, input.identity));
		if (existingIdentity && existingIdentity.id !== enrollment.reEnrollServerId) {
			throw new ControlError('conflict');
		}

		const serverId = enrollment.reEnrollServerId ?? crypto.randomUUID();
		const endpointRef = `remote:${serverId}`;
		if (enrollment.reEnrollServerId) {
			await tx
				.update(servers)
				.set({
					hostname: input.hostname,
					endpointRef,
					transportMode: 'outbound',
					agentIdentity: input.identity,
					protocolVersion: input.capabilities.protocolVersion,
					agentVersion: input.capabilities.agentVersion,
					capabilities: input.capabilities,
					dockerAvailable: input.capabilities.docker,
					status: 'Connected',
					connectionState: 'Online',
					lastConnectedAt: now,
					lastHeartbeatAt: now,
					updatedAt: now,
				})
				.where(eq(servers.id, serverId));
		} else {
			await tx.insert(servers).values({
				id: serverId,
				name: enrollment.serverName,
				hostname: input.hostname,
				endpointRef,
				transportMode: 'outbound',
				agentIdentity: input.identity,
				protocolVersion: input.capabilities.protocolVersion,
				agentVersion: input.capabilities.agentVersion,
				capabilities: input.capabilities,
				dockerAvailable: input.capabilities.docker,
				status: 'Connected',
				connectionState: 'Online',
				lastConnectedAt: now,
				lastHeartbeatAt: now,
			});
		}

		const envelope = encryptAgentToken(serverId, input.identity, issuedToken, env);
		const fp = tokenFingerprint(issuedToken);
		await tx
			.insert(agentCredentials)
			.values({
				id: crypto.randomUUID(),
				serverId,
				agentIdentity: input.identity,
				tokenFingerprint: fp,
				envelope,
				status: 'active',
				issuedAt: now,
				expiresAt,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: agentCredentials.serverId,
				set: {
					agentIdentity: input.identity,
					tokenFingerprint: fp,
					envelope,
					previousEnvelope: null,
					previousExpiresAt: null,
					status: 'active',
					issuedAt: now,
					expiresAt,
					rotatedAt: now,
					revokedAt: null,
					updatedAt: now,
				},
			});

		if (enrollment.groupId) {
			await tx
				.insert(serverGroupMembers)
				.values({ groupId: enrollment.groupId, serverId })
				.onConflictDoNothing();
		}
		for (const [key, labelVal] of Object.entries(enrollment.labels)) {
			await tx
				.insert(serverLabels)
				.values({ serverId, key, value: labelVal, updatedAt: now })
				.onConflictDoUpdate({
					target: [serverLabels.serverId, serverLabels.key],
					set: { value: labelVal, updatedAt: now },
				});
		}

		await tx
			.update(agentEnrollments)
			.set({ usedAt: now, serverId })
			.where(eq(agentEnrollments.id, enrollment.id));

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: enrollment.createdBy,
			action: enrollment.reEnrollServerId
				? 'agent.enrollment.re_enrolled'
				: 'agent.enrollment.complete',
			resourceType: 'server',
			resourceId: serverId,
			result: 'Success',
			metadata: {
				identity: input.identity,
				fingerprint: fp,
				agentVersion: input.capabilities.agentVersion,
			},
		});

		return { serverId, serverName: enrollment.serverName, fingerprint: fp };
	});

	registerAgentSession(enrolled.serverId, input.identity);
	return {
		serverId: enrolled.serverId,
		serverName: enrolled.serverName,
		identity: input.identity,
		token: issuedToken,
		tokenFingerprint: enrolled.fingerprint,
		expiresAt: expiresAt.toISOString(),
		protocolVersion: SUPPORTED_PROTOCOL_VERSION,
	};
}

// ── Agent Credential Lifecycle (Sections 28 & 33) ───────────────────────────

export async function getAgentCredentialStatus(serverId: string) {
	const [record] = await database()
		.db.select({
			id: agentCredentials.id,
			serverId: agentCredentials.serverId,
			agentIdentity: agentCredentials.agentIdentity,
			tokenFingerprint: agentCredentials.tokenFingerprint,
			status: agentCredentials.status,
			issuedAt: agentCredentials.issuedAt,
			expiresAt: agentCredentials.expiresAt,
			rotatedAt: agentCredentials.rotatedAt,
			revokedAt: agentCredentials.revokedAt,
		})
		.from(agentCredentials)
		.where(eq(agentCredentials.serverId, serverId));
	if (!record) return null;
	const now = Date.now();
	const daysUntilExpiry = Math.floor((record.expiresAt.getTime() - now) / 86_400_000);
	const effectiveStatus = record.revokedAt
		? 'revoked'
		: record.expiresAt.getTime() <= now
			? 'expired'
			: record.status;
	return {
		...record,
		status: effectiveStatus,
		daysUntilExpiry,
		expiringSoon: effectiveStatus === 'active' && daysUntilExpiry <= 14,
		issuedAt: record.issuedAt.toISOString(),
		expiresAt: record.expiresAt.toISOString(),
		rotatedAt: record.rotatedAt?.toISOString() ?? null,
		revokedAt: record.revokedAt?.toISOString() ?? null,
	};
}

export async function rotateAgentCredential(serverId: string, actor: string, env = process.env) {
	await requireAdminActor(actor);
	const newToken = generateSecretToken();
	const now = new Date();
	const expiresAt = new Date(now.getTime() + CREDENTIAL_LIFETIME_DAYS * 86_400_000);
	const previousExpiresAt = new Date(now.getTime() + CREDENTIAL_ROTATION_OVERLAP_MS);

	const rotated = await database().db.transaction(async (tx) => {
		const [record] = await tx
			.select()
			.from(agentCredentials)
			.where(eq(agentCredentials.serverId, serverId))
			.for('update');
		if (!record || record.revokedAt || record.status === 'revoked') {
			throw new ControlError('conflict');
		}
		const newEnvelope = encryptAgentToken(serverId, record.agentIdentity, newToken, env);
		const fp = tokenFingerprint(newToken);
		await tx
			.update(agentCredentials)
			.set({
				previousEnvelope: record.envelope,
				previousExpiresAt,
				envelope: newEnvelope,
				tokenFingerprint: fp,
				status: 'rotating',
				expiresAt,
				rotatedAt: now,
				updatedAt: now,
			})
			.where(eq(agentCredentials.id, record.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'agent.credential.rotate',
			resourceType: 'server',
			resourceId: serverId,
			result: 'Success',
			metadata: { fingerprint: fp, identity: record.agentIdentity },
		});
		return {
			serverId,
			identity: record.agentIdentity,
			tokenFingerprint: fp,
			expiresAt: expiresAt.toISOString(),
			overlapUntil: previousExpiresAt.toISOString(),
		};
	});

	invalidateAgentIdentityCache(`remote:${serverId}`);
	return rotated;
}

export async function revokeAgentCredential(serverId: string, actor: string) {
	await requireAdminActor(actor);
	const now = new Date();
	await database().db.transaction(async (tx) => {
		const [record] = await tx
			.select()
			.from(agentCredentials)
			.where(eq(agentCredentials.serverId, serverId))
			.for('update');
		if (!record) throw new ControlError('not_found');
		await tx
			.update(agentCredentials)
			.set({
				status: 'revoked',
				revokedAt: now,
				previousEnvelope: null,
				previousExpiresAt: null,
				updatedAt: now,
			})
			.where(eq(agentCredentials.id, record.id));
		await tx
			.update(servers)
			.set({ status: 'Unavailable', connectionState: 'Offline', updatedAt: now })
			.where(eq(servers.id, serverId));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'agent.credential.revoke',
			resourceType: 'server',
			resourceId: serverId,
			result: 'Success',
			metadata: { identity: record.agentIdentity },
		});
	});
	disconnectAgentSession(serverId);
	invalidateAgentIdentityCache(`remote:${serverId}`);
	return { serverId, revokedAt: now.toISOString() };
}

// ── Agent Heartbeat & Reconnection Reconciliation (Sections 27 & 31) ────────

export async function recordAgentHeartbeat(
	serverId: string,
	identity: string,
	rawPayload: unknown,
	rotation?: { pendingToken?: string; expiresAt?: Date },
) {
	const payload = agentHeartbeatSchema.parse(rawPayload);
	if (payload.identity !== identity) throw new ControlError('forbidden');
	const now = new Date();
	const wasConnected = isAgentConnected(serverId);
	registerAgentSession(serverId, identity);

	const compatibility = checkAgentCompatibility(
		payload.capabilities.protocolVersion,
		payload.capabilities.agentVersion,
	);
	const compatible = compatibility.compatible;
	const connectionState: ServerConnectionState =
		!compatible || !payload.dockerAvailable ? 'Degraded' : 'Online';

	await database()
		.db.update(servers)
		.set({
			status: 'Connected',
			connectionState,
			agentVersion: payload.capabilities.agentVersion,
			protocolVersion: payload.capabilities.protocolVersion,
			capabilities: payload.capabilities,
			dockerAvailable: payload.dockerAvailable,
			cpuCores: payload.cpuCores ?? null,
			memoryTotalBytes: payload.memoryTotalBytes ?? null,
			memoryAvailableBytes: payload.memoryAvailableBytes ?? null,
			diskTotalBytes: payload.diskTotalBytes ?? null,
			diskAvailableBytes: payload.diskAvailableBytes ?? null,
			runningContainers: payload.runningContainers ?? null,
			lastConnectedAt: now,
			lastHeartbeatAt: now,
			updatedAt: now,
		})
		.where(eq(servers.id, serverId));

	if (
		Math.abs(now.getTime() - payload.timestamp) <= 120_000 &&
		(payload.cpuPercent != null || payload.memoryPercent != null || payload.diskPercent != null)
	) {
		await database()
			.db.insert(snapshots)
			.values({
				id: crypto.randomUUID(),
				serverId,
				timestamp: new Date(Math.floor(payload.timestamp / 60000) * 60000),
				cpu: payload.cpuPercent ?? null,
				memory: payload.memoryPercent ?? null,
				disk: payload.diskPercent ?? null,
				networkRx: null,
				networkTx: null,
			})
			.onConflictDoNothing();
		await pruneExpiredSnapshots(now);
	}

	let reconciledOperations = 0;
	if (!wasConnected) {
		reconciledOperations = await reconcileServerOperationsOnReconnect(serverId);
	}

	return {
		ok: true,
		serverProtocolVersion: SUPPORTED_PROTOCOL_VERSION,
		compatible,
		...(compatibility.reason ? { incompatibilityReason: compatibility.reason } : {}),
		connectionState,
		reconciledOperations,
		...(rotation?.pendingToken
			? {
					rotatedCredential: {
						token: rotation.pendingToken,
						expiresAt: rotation.expiresAt?.toISOString() ?? null,
					},
				}
			: {}),
	};
}

export async function reconcileServerOperationsOnReconnect(serverId: string): Promise<number> {
	const now = new Date();
	const staleThreshold = new Date(now.getTime() - 15 * 60 * 1000);
	const unfinished = await database()
		.db.select()
		.from(operations)
		.where(
			and(
				eq(operations.serverId, serverId),
				sql`${operations.status} IN ('Pending','Running')`,
			),
		);
	let touched = 0;
	for (const op of unfinished) {
		// Never blindly replay stale destructive or running operations after prolonged disconnect.
		if (op.status === 'Running' && op.startedAt && op.startedAt < staleThreshold) {
			await database()
				.db.update(operations)
				.set({
					manualIntervention: true,
					safeMessage:
						'Operation was in progress across an agent disconnection; inspect state before retrying.',
				})
				.where(eq(operations.id, op.id));
			touched += 1;
		} else if (
			op.status === 'Pending' &&
			op.leaseOwner &&
			op.leaseUntil &&
			op.leaseUntil < now
		) {
			await database()
				.db.update(operations)
				.set({ leaseOwner: null, leaseUntil: null })
				.where(eq(operations.id, op.id));
			touched += 1;
		}
	}
	return touched;
}

// ── Server Groups & Labels (Section 29) ─────────────────────────────────────

export async function listServerGroups() {
	const groups = await database().db.select().from(serverGroups).orderBy(serverGroups.name);
	const members = await database().db.select().from(serverGroupMembers);
	return groups.map((group) => ({
		id: group.id,
		name: group.name,
		description: group.description,
		serverIds: members.filter((m) => m.groupId === group.id).map((m) => m.serverId),
		createdAt: group.createdAt.toISOString(),
		updatedAt: group.updatedAt.toISOString(),
	}));
}

export async function createServerGroup(value: unknown, actor: string) {
	await requireAdminActor(actor);
	const input = serverGroupCreateSchema.parse(value);
	const id = crypto.randomUUID();
	const [existing] = await database()
		.db.select({ id: serverGroups.id })
		.from(serverGroups)
		.where(eq(serverGroups.name, input.name));
	if (existing) throw new ControlError('conflict');
	await database().db.insert(serverGroups).values({
		id,
		name: input.name,
		description: input.description,
		createdBy: actor,
	});
	await audit(actor, 'server_group.create', 'server_group', id, 'Success', { name: input.name });
	return { id, name: input.name, description: input.description };
}

export async function renameServerGroup(value: unknown, actor: string) {
	await requireAdminActor(actor);
	const input = serverGroupRenameSchema.parse(value);
	const [group] = await database()
		.db.select()
		.from(serverGroups)
		.where(eq(serverGroups.id, input.groupId));
	if (!group) throw new ControlError('not_found');
	const [conflict] = await database()
		.db.select({ id: serverGroups.id })
		.from(serverGroups)
		.where(eq(serverGroups.name, input.name));
	if (conflict && conflict.id !== input.groupId) throw new ControlError('conflict');
	await database()
		.db.update(serverGroups)
		.set({
			name: input.name,
			description: input.description ?? group.description,
			updatedAt: new Date(),
		})
		.where(eq(serverGroups.id, input.groupId));
	await audit(actor, 'server_group.rename', 'server_group', input.groupId, 'Success', {
		name: input.name,
	});
	return { id: input.groupId, name: input.name };
}

export async function deleteServerGroup(groupId: string, actor: string) {
	await requireAdminActor(actor);
	const [group] = await database()
		.db.select()
		.from(serverGroups)
		.where(eq(serverGroups.id, groupId));
	if (!group) throw new ControlError('not_found');
	const members = await database()
		.db.select({ serverId: serverGroupMembers.serverId })
		.from(serverGroupMembers)
		.where(eq(serverGroupMembers.groupId, groupId))
		.limit(1);
	if (members.length > 0) throw new ControlError('conflict');
	await database().db.delete(serverGroups).where(eq(serverGroups.id, groupId));
	await audit(actor, 'server_group.delete', 'server_group', groupId, 'Success', {
		name: group.name,
	});
	return { id: groupId };
}

export async function assignServerToGroup(groupId: string, serverId: string, actor: string) {
	await requireAdminActor(actor);
	const [group] = await database()
		.db.select({ id: serverGroups.id })
		.from(serverGroups)
		.where(eq(serverGroups.id, groupId));
	const [host] = await database()
		.db.select({ id: servers.id })
		.from(servers)
		.where(eq(servers.id, serverId));
	if (!group || !host) throw new ControlError('not_found');
	await database()
		.db.insert(serverGroupMembers)
		.values({ groupId, serverId })
		.onConflictDoNothing();
	await audit(actor, 'server_group.assign', 'server_group', groupId, 'Success', { serverId });
	return { groupId, serverId };
}

export async function removeServerFromGroup(groupId: string, serverId: string, actor: string) {
	await requireAdminActor(actor);
	await database()
		.db.delete(serverGroupMembers)
		.where(
			and(eq(serverGroupMembers.groupId, groupId), eq(serverGroupMembers.serverId, serverId)),
		);
	await audit(actor, 'server_group.remove', 'server_group', groupId, 'Success', { serverId });
	return { groupId, serverId };
}

export async function setServerLabels(
	serverId: string,
	rawLabels: Record<string, string>,
	actor: string,
) {
	await requireAdminActor(actor);
	const labels = serverLabelsSchema.parse(rawLabels);
	const [host] = await database()
		.db.select({ id: servers.id })
		.from(servers)
		.where(eq(servers.id, serverId));
	if (!host) throw new ControlError('not_found');
	const now = new Date();
	await database().db.transaction(async (tx) => {
		await tx.delete(serverLabels).where(eq(serverLabels.serverId, serverId));
		const entries = Object.entries(labels);
		if (entries.length) {
			await tx
				.insert(serverLabels)
				.values(entries.map(([key, value]) => ({ serverId, key, value, updatedAt: now })));
		}
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'server.labels.update',
			resourceType: 'server',
			resourceId: serverId,
			result: 'Success',
			metadata: { count: entries.length },
		});
	});
	return { serverId, labels };
}

// ── Fleet Monitoring Overview (Section 30) ──────────────────────────────────

type DbExecutor =
	| ReturnType<typeof database>['db']
	| Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

export async function fleetOverview(
	filter?: {
		groupId?: string;
		labelKey?: string;
		labelValue?: string;
	},
	db: DbExecutor = database().db,
) {
	const now = new Date();
	const [
		allServers,
		allGroups,
		allMembers,
		allLabels,
		allCredentials,
		allWebsites,
		allDbInstances,
		allRepositories,
		allSecurity,
		activeReservations,
	] = await Promise.all([
		db.select().from(servers).orderBy(servers.createdAt),
		db.select().from(serverGroups).orderBy(serverGroups.name),
		db.select().from(serverGroupMembers),
		db.select().from(serverLabels),
		db
			.select({
				serverId: agentCredentials.serverId,
				agentIdentity: agentCredentials.agentIdentity,
				tokenFingerprint: agentCredentials.tokenFingerprint,
				status: agentCredentials.status,
				expiresAt: agentCredentials.expiresAt,
				rotatedAt: agentCredentials.rotatedAt,
				revokedAt: agentCredentials.revokedAt,
			})
			.from(agentCredentials),
		db.select({ serverId: websites.serverId }).from(websites).where(isNull(websites.deletedAt)),
		db
			.select({ serverId: databaseInstances.serverId })
			.from(databaseInstances)
			.where(isNull(databaseInstances.deletedAt)),
		db
			.select({
				serverId: backupRepositories.serverId,
				health: backupRepositories.health,
			})
			.from(backupRepositories),
		db
			.select({
				serverId: securityInstallations.serverId,
				ownership: securityInstallations.ownership,
				desired: securityInstallations.desired,
				lastObservedAt: securityInstallations.lastObservedAt,
			})
			.from(securityInstallations),
		db
			.select({
				serverId: placementReservations.serverId,
				cpuCores: placementReservations.cpuCores,
				memoryMib: placementReservations.memoryMib,
				storageMib: placementReservations.storageMib,
			})
			.from(placementReservations)
			.where(
				and(
					eq(placementReservations.status, 'reserved'),
					gt(placementReservations.expiresAt, now),
				),
			),
	]);

	const groupSet = filter?.groupId
		? new Set(allMembers.filter((m) => m.groupId === filter.groupId).map((m) => m.serverId))
		: null;
	const labelSet = filter?.labelKey
		? new Set(
				allLabels
					.filter(
						(l) =>
							l.key === filter.labelKey &&
							(!filter.labelValue || l.value === filter.labelValue),
					)
					.map((l) => l.serverId),
			)
		: null;

	const filtered = allServers.filter(
		(s) => (!groupSet || groupSet.has(s.id)) && (!labelSet || labelSet.has(s.id)),
	);

	const memberGroupsByServer = new Map<string, string[]>();
	for (const m of allMembers) {
		const list = memberGroupsByServer.get(m.serverId) ?? [];
		list.push(m.groupId);
		memberGroupsByServer.set(m.serverId, list);
	}
	const labelsByServer = new Map<string, Record<string, string>>();
	for (const l of allLabels) {
		const rec = labelsByServer.get(l.serverId) ?? {};
		rec[l.key] = l.value;
		labelsByServer.set(l.serverId, rec);
	}
	const credByServer = new Map(allCredentials.map((c) => [c.serverId, c]));
	const websiteCountByServer = new Map<string, number>();
	for (const w of allWebsites) {
		websiteCountByServer.set(w.serverId, (websiteCountByServer.get(w.serverId) ?? 0) + 1);
	}
	const dbCountByServer = new Map<string, number>();
	for (const d of allDbInstances) {
		dbCountByServer.set(d.serverId, (dbCountByServer.get(d.serverId) ?? 0) + 1);
	}
	const reposByServer = new Map<string, (typeof allRepositories)[number][]>();
	for (const r of allRepositories) {
		const list = reposByServer.get(r.serverId) ?? [];
		list.push(r);
		reposByServer.set(r.serverId, list);
	}
	const securityByServer = new Map(allSecurity.map((s) => [s.serverId, s]));
	const reservationsByServer = new Map<string, (typeof activeReservations)[number][]>();
	for (const r of activeReservations) {
		const list = reservationsByServer.get(r.serverId) ?? [];
		list.push(r);
		reservationsByServer.set(r.serverId, list);
	}

	const serverSummaries = filtered.map((row) => {
		const state = deriveConnectionState(row, now);
		const memberGroupIds = memberGroupsByServer.get(row.id) ?? [];
		const labels = labelsByServer.get(row.id) ?? {};
		const cred = credByServer.get(row.id);
		const siteCount = websiteCountByServer.get(row.id) ?? 0;
		const dbCount = dbCountByServer.get(row.id) ?? 0;
		const repos = reposByServer.get(row.id) ?? [];
		const backupHealth =
			repos.length === 0
				? ('none' as const)
				: repos.some((r) => r.health === 'failed' || r.health === 'unavailable')
					? ('degraded' as const)
					: repos.every((r) => r.health === 'checked' || r.health === 'ready')
						? ('healthy' as const)
						: ('uninitialized' as const);
		const sec = securityByServer.get(row.id);
		const securityHealth = !sec
			? ('unconfigured' as const)
			: sec.ownership === 'managed' && sec.desired
				? sec.lastObservedAt
					? ('managed' as const)
					: ('pending' as const)
				: ('external' as const);
		const reservations = reservationsByServer.get(row.id) ?? [];

		return {
			id: row.id,
			name: row.name,
			hostname: row.hostname,
			transportMode: row.transportMode,
			agentIdentity: row.agentIdentity,
			protocolVersion: row.protocolVersion,
			protocolCompatible: row.protocolVersion
				? protocolCompatible(row.protocolVersion)
				: null,
			agentVersion: row.agentVersion,
			connectionState: state,
			status: row.status,
			dockerAvailable: row.dockerAvailable,
			capabilities: row.capabilities,
			lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
			lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
			telemetry: {
				cpuCores: row.cpuCores,
				memoryTotalBytes: row.memoryTotalBytes,
				memoryAvailableBytes: row.memoryAvailableBytes,
				diskTotalBytes: row.diskTotalBytes,
				diskAvailableBytes: row.diskAvailableBytes,
				runningContainers: row.runningContainers,
			},
			reserved: {
				cpuCores: reservations.reduce((acc, r) => acc + r.cpuCores, 0),
				memoryMib: reservations.reduce((acc, r) => acc + r.memoryMib, 0),
				storageMib: reservations.reduce((acc, r) => acc + r.storageMib, 0),
			},
			groupIds: memberGroupIds,
			labels,
			websitesCount: siteCount,
			databaseInstancesCount: dbCount,
			backupHealth,
			securityHealth,
			credential: cred
				? {
						fingerprint: cred.tokenFingerprint,
						status: cred.revokedAt
							? 'revoked'
							: cred.expiresAt <= now
								? 'expired'
								: cred.status,
						expiresAt: cred.expiresAt.toISOString(),
						daysUntilExpiry: Math.floor(
							(cred.expiresAt.getTime() - now.getTime()) / 86_400_000,
						),
						expiringSoon:
							!cred.revokedAt &&
							cred.expiresAt.getTime() - now.getTime() <= 14 * 86_400_000,
					}
				: null,
		};
	});

	const countByState = (target: ServerConnectionState) =>
		serverSummaries.filter((s) => s.connectionState === target).length;

	// Never treat missing telemetry as zero capacity; aggregate only measured hosts.
	const withCpu = serverSummaries.filter((s) => s.telemetry.cpuCores != null);
	const withMem = serverSummaries.filter((s) => s.telemetry.memoryTotalBytes != null);
	const withDisk = serverSummaries.filter((s) => s.telemetry.diskTotalBytes != null);
	const withContainers = serverSummaries.filter((s) => s.telemetry.runningContainers != null);

	const versionCounts: Record<string, number> = {};
	for (const s of serverSummaries) {
		const ver = s.agentVersion ?? 'unknown';
		versionCounts[ver] = (versionCounts[ver] ?? 0) + 1;
	}

	return {
		measuredAt: now.toISOString(),
		totals: {
			servers: serverSummaries.length,
			online: countByState('Online'),
			offline: countByState('Offline'),
			degraded: countByState('Degraded'),
			stale: countByState('Stale'),
			unknown: countByState('Unknown'),
			cpuCores: withCpu.length
				? withCpu.reduce((sum, s) => sum + (s.telemetry.cpuCores ?? 0), 0)
				: null,
			cpuReportedServers: withCpu.length,
			memoryTotalBytes: withMem.length
				? withMem.reduce((sum, s) => sum + (s.telemetry.memoryTotalBytes ?? 0), 0)
				: null,
			memoryAvailableBytes: withMem.length
				? withMem.reduce((sum, s) => sum + (s.telemetry.memoryAvailableBytes ?? 0), 0)
				: null,
			memoryReportedServers: withMem.length,
			diskTotalBytes: withDisk.length
				? withDisk.reduce((sum, s) => sum + (s.telemetry.diskTotalBytes ?? 0), 0)
				: null,
			diskAvailableBytes: withDisk.length
				? withDisk.reduce((sum, s) => sum + (s.telemetry.diskAvailableBytes ?? 0), 0)
				: null,
			diskReportedServers: withDisk.length,
			runningContainers: withContainers.length
				? withContainers.reduce((sum, s) => sum + (s.telemetry.runningContainers ?? 0), 0)
				: null,
			containersReportedServers: withContainers.length,
			websites: serverSummaries.reduce((sum, s) => sum + s.websitesCount, 0),
			databaseInstances: serverSummaries.reduce(
				(sum, s) => sum + s.databaseInstancesCount,
				0,
			),
			healthyBackupServers: serverSummaries.filter((s) => s.backupHealth === 'healthy')
				.length,
			degradedBackupServers: serverSummaries.filter((s) => s.backupHealth === 'degraded')
				.length,
			managedSecurityServers: serverSummaries.filter((s) => s.securityHealth === 'managed')
				.length,
			agentVersions: versionCounts,
		},
		groups: allGroups.map((g) => ({
			id: g.id,
			name: g.name,
			description: g.description,
			serverIds: allMembers.filter((m) => m.groupId === g.id).map((m) => m.serverId),
		})),
		servers: serverSummaries,
	};
}

// ── Workload Placement & Reservations (Section 32) ──────────────────────────

export interface PlacementCandidate {
	serverId: string;
	serverName: string;
	eligible: boolean;
	score: number;
	reasons: string[];
	availableCpuCores: number | null;
	availableMemoryMib: number | null;
	availableStorageMib: number | null;
}

export async function evaluatePlacement(
	rawRequest: unknown,
	db: DbExecutor = database().db,
): Promise<{
	recommendedServerId: string | null;
	candidates: PlacementCandidate[];
}> {
	const request = placementRequestSchema.parse(rawRequest);
	const overview = await fleetOverview({ groupId: request.groupId }, db);

	const candidates: PlacementCandidate[] = overview.servers.map((srv) => {
		const reasons: string[] = [];
		let eligible = true;

		if (
			request.mode === 'manual' &&
			request.manualServerId &&
			srv.id !== request.manualServerId
		) {
			return {
				serverId: srv.id,
				serverName: srv.name,
				eligible: false,
				score: 0,
				reasons: ['Not the manually selected server'],
				availableCpuCores: null,
				availableMemoryMib: null,
				availableStorageMib: null,
			};
		}

		if (srv.connectionState !== 'Online') {
			eligible = false;
			reasons.push(`Agent is ${srv.connectionState.toLowerCase()}`);
		}
		if (srv.dockerAvailable !== true) {
			eligible = false;
			reasons.push('Docker is unavailable or unverified');
		}
		for (const cap of request.requiredCapabilities) {
			const caps: AgentCapabilities | null = srv.capabilities;
			if (caps && !caps[cap]) {
				eligible = false;
				reasons.push(`Missing capability: ${cap}`);
			}
		}
		for (const [k, v] of Object.entries(request.labelSelectors)) {
			if (srv.labels[k] !== v) {
				eligible = false;
				reasons.push(`Label mismatch: ${k}=${v}`);
			}
		}

		const availCpu =
			srv.telemetry.cpuCores != null
				? Math.max(0, srv.telemetry.cpuCores - srv.reserved.cpuCores)
				: null;
		const availMemMib =
			srv.telemetry.memoryAvailableBytes != null
				? Math.max(
						0,
						Math.floor(srv.telemetry.memoryAvailableBytes / (1024 * 1024)) -
							srv.reserved.memoryMib,
					)
				: null;
		const availDiskMib =
			srv.telemetry.diskAvailableBytes != null
				? Math.max(
						0,
						Math.floor(srv.telemetry.diskAvailableBytes / (1024 * 1024)) -
							srv.reserved.storageMib,
					)
				: null;

		if (availCpu == null) {
			eligible = false;
			reasons.push('CPU capacity unknown');
		} else if (availCpu < request.cpuCores) {
			eligible = false;
			reasons.push(
				`Insufficient unreserved CPU (${availCpu.toFixed(1)} < ${request.cpuCores})`,
			);
		}
		if (availMemMib == null) {
			eligible = false;
			reasons.push('Memory capacity unknown');
		} else if (availMemMib < request.memoryMib) {
			eligible = false;
			reasons.push(
				`Insufficient free memory (${availMemMib} MiB < ${request.memoryMib} MiB)`,
			);
		}
		if (request.storageMib > 0) {
			if (availDiskMib == null) {
				eligible = false;
				reasons.push('Storage capacity unknown');
			} else if (availDiskMib < request.storageMib) {
				eligible = false;
				reasons.push(
					`Insufficient free storage (${availDiskMib} MiB < ${request.storageMib} MiB)`,
				);
			}
		}

		let score = 0;
		if (eligible) {
			const cpuHeadroom = Math.min(
				40,
				((availCpu ?? 0) / Math.max(request.cpuCores, 0.1)) * 10,
			);
			const memHeadroom = Math.min(
				40,
				((availMemMib ?? 0) / Math.max(request.memoryMib, 1)) * 10,
			);
			const diskHeadroom =
				request.storageMib > 0
					? Math.min(20, ((availDiskMib ?? 0) / request.storageMib) * 5)
					: 20;
			score = Math.round(cpuHeadroom + memHeadroom + diskHeadroom);
			reasons.push('Meets availability, capability, label, and capacity requirements');
		}

		return {
			serverId: srv.id,
			serverName: srv.name,
			eligible,
			score,
			reasons,
			availableCpuCores: availCpu,
			availableMemoryMib: availMemMib,
			availableStorageMib: availDiskMib,
		};
	});

	candidates.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score);
	const recommended = candidates.find((c) => c.eligible)?.serverId ?? null;
	return { recommendedServerId: recommended, candidates };
}

export async function reservePlacement(rawRequest: unknown, actor: string) {
	await requireAdminActor(actor);
	const request = placementRequestSchema.parse(rawRequest);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + PLACEMENT_RESERVATION_TTL_MS);

	return database().db.transaction(async (tx) => {
		// Serialize placement reservations so concurrent provisioning never double-allocates capacity.
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711831)`);
		await tx
			.update(placementReservations)
			.set({ status: 'expired', updatedAt: now })
			.where(
				and(
					eq(placementReservations.status, 'reserved'),
					lt(placementReservations.expiresAt, now),
				),
			);

		const evaluation = await evaluatePlacement(request, tx);
		const chosenId =
			request.mode === 'manual' ? request.manualServerId : evaluation.recommendedServerId;
		const chosen = evaluation.candidates.find((c) => c.serverId === chosenId);
		if (!chosen || !chosen.eligible) {
			throw new ControlError('conflict');
		}

		const id = crypto.randomUUID();
		await tx.insert(placementReservations).values({
			id,
			serverId: chosen.serverId,
			workloadType: request.workloadType,
			workloadName: request.workloadName,
			cpuCores: request.cpuCores,
			memoryMib: request.memoryMib,
			storageMib: request.storageMib,
			status: 'reserved',
			requestedBy: actor,
			expiresAt,
		});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'placement.reserve',
			resourceType: 'server',
			resourceId: chosen.serverId,
			result: 'Success',
			metadata: {
				reservationId: id,
				workloadType: request.workloadType,
				cpuCores: request.cpuCores,
				memoryMib: request.memoryMib,
				storageMib: request.storageMib,
			},
		});
		return {
			id,
			serverId: chosen.serverId,
			serverName: chosen.serverName,
			score: chosen.score,
			expiresAt: expiresAt.toISOString(),
		};
	});
}

export async function releasePlacementReservation(id: string, actor: string) {
	await requireAdminActor(actor);
	await database()
		.db.update(placementReservations)
		.set({ status: 'released', updatedAt: new Date() })
		.where(and(eq(placementReservations.id, id), eq(placementReservations.status, 'reserved')));
	return { id, status: 'released' };
}

// ── Verified Agent Release Verification (Section 33) ────────────────────────

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function verifySignedAgentRelease(
	rawRelease: unknown,
	env = process.env,
): VerifiedAgentRelease {
	const release = verifiedAgentReleaseSchema.parse(rawRelease);
	const payload = `syscraft-agent-release-v1\n${release.releaseTag}\n${release.version}\n${release.protocolVersion}\n${release.architecture}\n${release.sha256}`;

	const publicKeyRaw = env.SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY?.trim();
	if (publicKeyRaw) {
		if (release.signature.length !== 128) {
			throw new ControlError('forbidden');
		}
		const keyObj = publicKeyRaw.startsWith('-----BEGIN ')
			? createPublicKey(publicKeyRaw)
			: /^[a-fA-F0-9]{64}$/.test(publicKeyRaw)
				? createPublicKey({
						key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyRaw, 'hex')]),
						format: 'der',
						type: 'spki',
					})
				: (() => {
						throw new ControlError('unsupported_operation');
					})();
		const ok = verifySignature(
			null,
			Buffer.from(payload, 'utf8'),
			keyObj,
			Buffer.from(release.signature, 'hex'),
		);
		if (!ok) throw new ControlError('forbidden');
		return release;
	}

	const signingKey = env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY;
	if (!signingKey || signingKey.length < 32) {
		throw new ControlError('unsupported_operation');
	}
	if (release.signature.length !== 64) {
		throw new ControlError('forbidden');
	}
	const expected = createHmac('sha256', signingKey).update(payload).digest('hex');
	const left = Buffer.from(expected, 'hex');
	const right = Buffer.from(release.signature, 'hex');
	if (left.length !== right.length || !timingSafeEqual(left, right)) {
		throw new ControlError('forbidden');
	}
	return release;
}

// ── Fleet Operations (Sections 33 & 34) ─────────────────────────────────────

export async function createFleetOperation(rawInput: unknown, actor: string, env = process.env) {
	await requireAdminActor(actor);
	const input: FleetOperationCreate = fleetOperationCreateSchema.parse(rawInput);

	const uniqueServerIds = [...new Set(input.serverIds)];
	if (input.type === 'agent_update') {
		if (!input.release) throw new ControlError('validation_error');
		verifySignedAgentRelease(input.release, env);
	}

	const created = await database().db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(fleetOperations)
			.where(eq(fleetOperations.idempotencyKey, input.idempotencyKey));
		if (existing) return existing;

		const targetServers = await tx
			.select({ id: servers.id })
			.from(servers)
			.where(inArray(servers.id, uniqueServerIds));
		if (targetServers.length !== uniqueServerIds.length) {
			throw new ControlError('not_found');
		}

		// Protect production servers: never update every production server simultaneously by default.
		const prodLabels = await tx
			.select({ serverId: serverLabels.serverId })
			.from(serverLabels)
			.where(
				and(
					inArray(serverLabels.serverId, uniqueServerIds),
					eq(serverLabels.key, 'environment'),
					eq(serverLabels.value, 'production'),
				),
			);
		const prodCount = prodLabels.length;
		const effectiveConcurrency =
			input.type === 'agent_update' && prodCount > 1 && input.rolloutStrategy !== 'parallel'
				? 1
				: input.concurrencyLimit;

		const id = crypto.randomUUID();
		const [parent] = await tx
			.insert(fleetOperations)
			.values({
				id,
				type: input.type,
				status: 'Pending',
				concurrencyLimit: effectiveConcurrency,
				rolloutStrategy: input.rolloutStrategy,
				parameters: input.release ? { release: input.release } : {},
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
			})
			.returning();

		await tx.insert(fleetOperationTargets).values(
			uniqueServerIds.map((serverId, index) => ({
				id: crypto.randomUUID(),
				fleetOperationId: id,
				serverId,
				orderIndex: index,
				status: 'Pending',
			})),
		);

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `fleet.${input.type}`,
			resourceType: 'fleet_operation',
			resourceId: id,
			result: 'Pending',
			metadata: {
				targetCount: uniqueServerIds.length,
				rolloutStrategy: input.rolloutStrategy,
				concurrencyLimit: effectiveConcurrency,
			},
		});
		return parent!;
	});

	return getFleetOperation(created.id);
}

export async function executeFleetOperation(
	fleetOperationId: string,
	actor: string,
	requestId: string = crypto.randomUUID(),
) {
	await requireAdminActor(actor);
	const [parent] = await database()
		.db.select()
		.from(fleetOperations)
		.where(eq(fleetOperations.id, fleetOperationId));
	if (!parent) throw new ControlError('not_found');
	if (['Succeeded', 'Failed', 'PartiallyFailed', 'Cancelled'].includes(parent.status)) {
		return getFleetOperation(fleetOperationId);
	}

	const now = new Date();
	await database()
		.db.update(fleetOperations)
		.set({ status: 'Running', startedAt: parent.startedAt ?? now })
		.where(eq(fleetOperations.id, fleetOperationId));

	const targets = await database()
		.db.select()
		.from(fleetOperationTargets)
		.where(eq(fleetOperationTargets.fleetOperationId, fleetOperationId))
		.orderBy(fleetOperationTargets.orderIndex);

	const runOne = async (target: typeof fleetOperationTargets.$inferSelect): Promise<boolean> => {
		const [freshParent] = await database()
			.db.select({ status: fleetOperations.status })
			.from(fleetOperations)
			.where(eq(fleetOperations.id, fleetOperationId));
		if (freshParent?.status === 'Cancelled') {
			await database()
				.db.update(fleetOperationTargets)
				.set({ status: 'Cancelled', completedAt: new Date() })
				.where(
					and(
						eq(fleetOperationTargets.id, target.id),
						eq(fleetOperationTargets.status, 'Pending'),
					),
				);
			return false;
		}
		await database()
			.db.update(fleetOperationTargets)
			.set({ status: 'Running', startedAt: new Date() })
			.where(eq(fleetOperationTargets.id, target.id));

		try {
			const [host] = await database()
				.db.select()
				.from(servers)
				.where(eq(servers.id, target.serverId));
			if (!host) throw new ControlError('not_found');
			let resultPayload: Record<string, unknown> = {};

			if (parent.type === 'reconcile_status') {
				const polled = await pollServer(host, requestId);
				if (polled.error) throw new ControlError(polled.error as never);
				const reconciled = await reconcileServerOperationsOnReconnect(host.id);
				resultPayload = {
					status: polled.server.status,
					agentVersion: polled.server.agentVersion,
					reconciledOperations: reconciled,
				};
			} else if (parent.type === 'rotate_credentials') {
				const rotated = await rotateAgentCredential(host.id, actor);
				resultPayload = {
					fingerprint: rotated.tokenFingerprint,
					expiresAt: rotated.expiresAt,
				};
			} else if (parent.type === 'proxy_check') {
				const { proxyObservationSchema } = await import('@syscraft/api-contract');
				const proxy = await agentQuery(
					host.endpointRef,
					`/api/v1/proxy/${host.id}`,
					proxyObservationSchema,
					requestId,
				);
				resultPayload = {
					state: proxy.status,
					version: proxy.version ?? null,
					routers: proxy.routers?.length ?? 0,
				};
			} else if (parent.type === 'security_sync') {
				const { managedSecurityObservationSchema } = await import('@syscraft/api-contract');
				const sec = await agentQuery(
					host.endpointRef,
					`/api/v1/security/${host.id}`,
					managedSecurityObservationSchema,
					requestId,
				);
				resultPayload = { lapi: sec.lapi, version: sec.version };
			} else if (parent.type === 'agent_update') {
				const release = verifiedAgentReleaseSchema.parse(parent.parameters.release);
				const status = await agentQuery(
					host.endpointRef,
					'/api/v1/status',
					agentIdentitySchema,
					requestId,
				);
				const compatible = protocolCompatible(status.api_version, status.version);
				if (!compatible) throw new ControlError('unsupported_operation');
				const updateBody = JSON.stringify({
					releaseTag: release.releaseTag,
					version: release.version,
					protocolVersion: release.protocolVersion,
					architecture: release.architecture,
					sha256: release.sha256,
					...(release.downloadUrl ? { downloadUrl: release.downloadUrl } : {}),
				});
				const updateReply = await requestAgent(
					host.endpointRef,
					'/api/v1/agent/update',
					requestId,
					process.env,
					90_000,
					{ body: updateBody },
				);
				invalidateAgentIdentityCache(host.endpointRef);
				const fetchPostStatus = () =>
					agentQuery(
						host.endpointRef,
						'/api/v1/status',
						agentIdentitySchema,
						requestId,
						process.env,
						{ skipCache: true },
					);
				let postStatus: Awaited<ReturnType<typeof fetchPostStatus>>;
				if ((updateReply as { status?: string })?.status === 'restarting') {
					let lastError: unknown;
					for (let attempt = 0; attempt < 3; attempt++) {
						try {
							postStatus = await fetchPostStatus();
							lastError = undefined;
							break;
						} catch (err) {
							lastError = err;
							if (attempt < 2)
								await new Promise((resolve) => setTimeout(resolve, 250));
						}
					}
					if (lastError !== undefined) throw lastError;
				} else {
					postStatus = await fetchPostStatus();
				}
				resultPayload = {
					verifiedRelease: release.releaseTag,
					verifiedSha256: release.sha256,
					previousVersion: status.version,
					targetVersion: release.version,
					postHealthStatus: postStatus!.status,
					updateReply,
				};
			}

			await database()
				.db.update(fleetOperationTargets)
				.set({
					status: 'Succeeded',
					result: resultPayload,
					completedAt: new Date(),
				})
				.where(eq(fleetOperationTargets.id, target.id));
			return true;
		} catch (error) {
			const code = error instanceof ControlError ? error.code : 'internal_error';
			await database()
				.db.update(fleetOperationTargets)
				.set({
					status: 'Failed',
					errorCode: code,
					safeMessage: code.replaceAll('_', ' '),
					completedAt: new Date(),
				})
				.where(eq(fleetOperationTargets.id, target.id));
			return false;
		}
	};

	const pending = targets.filter((t) => t.status === 'Pending');
	const runBatches = async (items: typeof pending, batchSize: number) => {
		for (let i = 0; i < items.length; i += batchSize) {
			const batch = items.slice(i, i + batchSize);
			const results = await Promise.all(batch.map(runOne));
			const remaining = items.slice(i + batchSize);
			const failedInBatch = results.filter((ok) => !ok).length;
			if (remaining.length > 0 && failedInBatch / batch.length >= 0.5) {
				for (const skipped of remaining) {
					await database()
						.db.update(fleetOperationTargets)
						.set({
							status: 'Skipped',
							safeMessage:
								'Previous batch exceeded failure threshold; remaining rollout halted.',
							completedAt: new Date(),
						})
						.where(eq(fleetOperationTargets.id, skipped.id));
				}
				break;
			}
		}
	};

	if (parent.rolloutStrategy === 'canary' && pending.length > 0) {
		const [canary, ...rest] = pending;
		const canaryOk = await runOne(canary!);
		if (!canaryOk) {
			for (const skipped of rest) {
				await database()
					.db.update(fleetOperationTargets)
					.set({
						status: 'Skipped',
						safeMessage: 'Canary target failed; remaining rollout halted.',
						completedAt: new Date(),
					})
					.where(eq(fleetOperationTargets.id, skipped.id));
			}
		} else {
			await runBatches(rest, parent.concurrencyLimit);
		}
	} else {
		const batchSize = parent.rolloutStrategy === 'staggered' ? 1 : parent.concurrencyLimit;
		await runBatches(pending, batchSize);
	}

	const finalTargets = await database()
		.db.select()
		.from(fleetOperationTargets)
		.where(eq(fleetOperationTargets.fleetOperationId, fleetOperationId));

	const succeeded = finalTargets.filter((t) => t.status === 'Succeeded').length;
	const failed = finalTargets.filter((t) => t.status === 'Failed').length;
	const cancelled = finalTargets.filter((t) => t.status === 'Cancelled').length;
	const skipped = finalTargets.filter((t) => t.status === 'Skipped').length;

	const finalStatus =
		cancelled === finalTargets.length
			? 'Cancelled'
			: succeeded === finalTargets.length
				? 'Succeeded'
				: succeeded > 0 && (failed > 0 || skipped > 0 || cancelled > 0)
					? 'PartiallyFailed'
					: 'Failed';

	await database()
		.db.update(fleetOperations)
		.set({ status: finalStatus, completedAt: new Date() })
		.where(eq(fleetOperations.id, fleetOperationId));

	await audit(actor, `fleet.${parent.type}`, 'fleet_operation', fleetOperationId, finalStatus, {
		succeeded,
		failed,
		skipped,
		cancelled,
	});
	const { logEvent } = await import('./logger');
	logEvent(
		finalStatus === 'Succeeded' ? 'info' : 'warn',
		'syscraft-fleet',
		'fleet_operation_finished',
		{
			requestId,
			operationId: fleetOperationId,
			operation: parent.type,
			result: finalStatus,
			succeeded,
			failed,
			skipped,
			cancelled,
		},
	);

	return getFleetOperation(fleetOperationId);
}

export async function cancelFleetOperation(fleetOperationId: string, actor: string) {
	await requireAdminActor(actor);
	const now = new Date();
	await database().db.transaction(async (tx) => {
		const [parent] = await tx
			.select()
			.from(fleetOperations)
			.where(eq(fleetOperations.id, fleetOperationId))
			.for('update');
		if (!parent) throw new ControlError('not_found');
		if (['Succeeded', 'Failed', 'PartiallyFailed', 'Cancelled'].includes(parent.status)) {
			throw new ControlError('conflict');
		}
		await tx
			.update(fleetOperationTargets)
			.set({ status: 'Cancelled', completedAt: now })
			.where(
				and(
					eq(fleetOperationTargets.fleetOperationId, fleetOperationId),
					eq(fleetOperationTargets.status, 'Pending'),
				),
			);
		await tx
			.update(fleetOperations)
			.set({ status: 'Cancelled', completedAt: now })
			.where(eq(fleetOperations.id, fleetOperationId));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'fleet.cancel',
			resourceType: 'fleet_operation',
			resourceId: fleetOperationId,
			result: 'Cancelled',
		});
	});
	return getFleetOperation(fleetOperationId);
}

export async function getFleetOperation(fleetOperationId: string) {
	const [parent] = await database()
		.db.select()
		.from(fleetOperations)
		.where(eq(fleetOperations.id, fleetOperationId));
	if (!parent) throw new ControlError('not_found');
	const targets = await database()
		.db.select({
			target: fleetOperationTargets,
			serverName: servers.name,
		})
		.from(fleetOperationTargets)
		.innerJoin(servers, eq(servers.id, fleetOperationTargets.serverId))
		.where(eq(fleetOperationTargets.fleetOperationId, fleetOperationId))
		.orderBy(fleetOperationTargets.orderIndex);
	return {
		id: parent.id,
		type: parent.type,
		status: parent.status,
		concurrencyLimit: parent.concurrencyLimit,
		rolloutStrategy: parent.rolloutStrategy,
		createdAt: parent.createdAt.toISOString(),
		startedAt: parent.startedAt?.toISOString() ?? null,
		completedAt: parent.completedAt?.toISOString() ?? null,
		targets: targets.map(({ target, serverName }) => ({
			id: target.id,
			serverId: target.serverId,
			serverName,
			status: target.status,
			errorCode: target.errorCode,
			safeMessage: target.safeMessage,
			result: target.result
				? Object.fromEntries(
						Object.entries(target.result).map(([k, v]) => [
							k,
							typeof v === 'string' ||
							typeof v === 'number' ||
							typeof v === 'boolean' ||
							v === null
								? v
								: String(v),
						]),
					)
				: null,
			startedAt: target.startedAt?.toISOString() ?? null,
			completedAt: target.completedAt?.toISOString() ?? null,
		})),
	};
}

export async function listFleetOperations() {
	const parents = await database()
		.db.select()
		.from(fleetOperations)
		.orderBy(desc(fleetOperations.createdAt))
		.limit(25);
	if (parents.length === 0) return [];
	const parentIds = parents.map((p) => p.id);
	const allTargets = await database()
		.db.select({
			target: fleetOperationTargets,
			serverName: servers.name,
		})
		.from(fleetOperationTargets)
		.innerJoin(servers, eq(servers.id, fleetOperationTargets.serverId))
		.where(inArray(fleetOperationTargets.fleetOperationId, parentIds))
		.orderBy(fleetOperationTargets.orderIndex);

	const targetsByOp = new Map<string, typeof allTargets>();
	for (const row of allTargets) {
		const list = targetsByOp.get(row.target.fleetOperationId) ?? [];
		list.push(row);
		targetsByOp.set(row.target.fleetOperationId, list);
	}

	return parents.map((parent) => ({
		id: parent.id,
		type: parent.type,
		status: parent.status,
		concurrencyLimit: parent.concurrencyLimit,
		rolloutStrategy: parent.rolloutStrategy,
		createdAt: parent.createdAt.toISOString(),
		startedAt: parent.startedAt?.toISOString() ?? null,
		completedAt: parent.completedAt?.toISOString() ?? null,
		targets: (targetsByOp.get(parent.id) ?? []).map(({ target, serverName }) => ({
			id: target.id,
			serverId: target.serverId,
			serverName,
			status: target.status,
			errorCode: target.errorCode,
			safeMessage: target.safeMessage,
			result: target.result
				? Object.fromEntries(
						Object.entries(target.result).map(([k, v]) => [
							k,
							typeof v === 'string' ||
							typeof v === 'number' ||
							typeof v === 'boolean' ||
							v === null
								? v
								: String(v),
						]),
					)
				: null,
			startedAt: target.startedAt?.toISOString() ?? null,
			completedAt: target.completedAt?.toISOString() ?? null,
		})),
	}));
}
