import '@tanstack/react-start/server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { verifyTunnelSignature } from './agent-tunnel';
import { configuration } from './database-credentials';
import { database } from './db';
import { agentCredentials } from './db/schema';
import { enrollments } from './enrollment';
import { ControlError } from './errors';
import { seal, unseal } from './operation-security';

const tokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
const payloadSchema = z
	.object({
		schema: z.literal('syscraft-agent-credential-v1'),
		serverId: z.uuid(),
		agentIdentity: z.string().min(1).max(64),
		purpose: z.literal('agent_transport'),
		token: tokenSchema,
	})
	.strict();
const envelopeSchema = z
	.object({
		version: z.literal(1),
		keyId: z.string(),
		ciphertext: z.string().max(10000),
	})
	.strict();

export function generateSecretToken(): string {
	return randomBytes(32).toString('hex');
}

export function hashEnrollmentToken(token: string): string {
	return createHash('sha256').update(`syscraft-enroll-v1:${token}`).digest('hex');
}

export function tokenFingerprint(token: string): string {
	return createHash('sha256').update(`syscraft-agent-fp:${token}`).digest('hex').slice(0, 16);
}

export function encryptAgentToken(
	serverId: string,
	agentIdentity: string,
	token: string,
	env = process.env,
): string {
	const { id, key } = configuration(env);
	return JSON.stringify({
		version: 1,
		keyId: id,
		ciphertext: seal(
			payloadSchema.parse({
				schema: 'syscraft-agent-credential-v1',
				serverId,
				agentIdentity,
				purpose: 'agent_transport',
				token,
			}),
			key,
		),
	});
}

export function decryptAgentToken(
	envelope: string,
	serverId: string,
	agentIdentity: string,
	env = process.env,
): string {
	try {
		const config = configuration(env);
		const parsed = envelopeSchema.parse(JSON.parse(envelope));
		const key =
			parsed.keyId === config.id
				? config.key
				: Object.hasOwn(config.previous, parsed.keyId)
					? config.previous[parsed.keyId]
					: undefined;
		if (!key) throw new Error('Unknown key');
		const payload = payloadSchema.parse(unseal(parsed.ciphertext, key));
		if (payload.serverId !== serverId || payload.agentIdentity !== agentIdentity) {
			throw new Error('Subject mismatch');
		}
		return payload.token;
	} catch {
		throw new ControlError('unauthorized');
	}
}

function constantEqual(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export interface AuthenticatedAgent {
	serverId: string;
	agentIdentity: string;
	activeToken: string;
	usedPreviousToken: boolean;
	rotating: boolean;
	expiresAt: Date;
}

export async function authenticateOutboundAgent(
	headers: Headers,
	method: string,
	path: string,
	body: string,
	env = process.env,
): Promise<AuthenticatedAgent> {
	const auth = headers.get('authorization');
	const supplied = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
	const identity = headers.get('x-syscraft-agent-id');
	const timestamp = headers.get('x-syscraft-timestamp');
	const signature = headers.get('x-syscraft-signature');
	if (!supplied || !tokenSchema.safeParse(supplied).success || !identity) {
		throw new ControlError('unauthorized');
	}
	const [record] = await database()
		.db.select()
		.from(agentCredentials)
		.where(eq(agentCredentials.agentIdentity, identity));
	if (!record || record.revokedAt || record.status === 'revoked') {
		throw new ControlError('unauthorized');
	}
	const now = new Date();
	if (record.expiresAt <= now) {
		throw new ControlError('unauthorized');
	}
	const activeToken = decryptAgentToken(
		record.envelope,
		record.serverId,
		record.agentIdentity,
		env,
	);
	if (
		constantEqual(supplied, activeToken) &&
		verifyTunnelSignature(activeToken, identity, method, path, timestamp, signature, body)
	) {
		if (record.status === 'rotating') {
			await database()
				.db.update(agentCredentials)
				.set({
					status: 'active',
					previousEnvelope: null,
					previousExpiresAt: null,
					updatedAt: now,
				})
				.where(eq(agentCredentials.id, record.id));
		}
		return {
			serverId: record.serverId,
			agentIdentity: record.agentIdentity,
			activeToken,
			usedPreviousToken: false,
			rotating: false,
			expiresAt: record.expiresAt,
		};
	}
	if (record.previousEnvelope && record.previousExpiresAt && record.previousExpiresAt > now) {
		const previousToken = decryptAgentToken(
			record.previousEnvelope,
			record.serverId,
			record.agentIdentity,
			env,
		);
		if (
			constantEqual(supplied, previousToken) &&
			verifyTunnelSignature(previousToken, identity, method, path, timestamp, signature, body)
		) {
			return {
				serverId: record.serverId,
				agentIdentity: record.agentIdentity,
				activeToken,
				usedPreviousToken: true,
				rotating: record.status === 'rotating',
				expiresAt: record.expiresAt,
			};
		}
	}
	throw new ControlError('unauthorized');
}

export async function resolveOutboundCredential(
	ref: string,
	env = process.env,
): Promise<{ serverId: string; identity: string; token: string } | null> {
	if (!ref.startsWith('remote:')) return null;
	const serverId = ref.slice('remote:'.length);
	const [record] = await database()
		.db.select()
		.from(agentCredentials)
		.where(eq(agentCredentials.serverId, serverId));
	const now = new Date();
	if (!record || record.revokedAt || record.status === 'revoked' || record.expiresAt <= now) {
		throw new ControlError('agent_unavailable');
	}
	const usePrevious =
		record.status === 'rotating' &&
		record.previousEnvelope &&
		record.previousExpiresAt &&
		record.previousExpiresAt > now;
	const token = decryptAgentToken(
		usePrevious ? record.previousEnvelope! : record.envelope,
		record.serverId,
		record.agentIdentity,
		env,
	);
	return { serverId: record.serverId, identity: record.agentIdentity, token };
}

export async function resolveAgentIdentity(
	endpointRef: string,
	env = process.env,
): Promise<string | null> {
	if (endpointRef.startsWith('remote:')) {
		const serverId = endpointRef.slice('remote:'.length);
		const [record] = await database()
			.db.select({
				agentIdentity: agentCredentials.agentIdentity,
				revokedAt: agentCredentials.revokedAt,
				status: agentCredentials.status,
				expiresAt: agentCredentials.expiresAt,
			})
			.from(agentCredentials)
			.where(eq(agentCredentials.serverId, serverId));
		if (
			!record ||
			record.revokedAt ||
			record.status === 'revoked' ||
			record.expiresAt <= new Date()
		)
			return null;
		return record.agentIdentity;
	}
	return enrollments(env)[endpointRef]?.identity ?? null;
}
