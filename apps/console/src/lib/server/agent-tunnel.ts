import '@tanstack/react-start/server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ControlError } from './errors';

export interface TunnelRequestEnvelope {
	callId: string;
	method: 'GET' | 'POST';
	path: string;
	headers: Record<string, string>;
	body?: string;
	issuedAt: number;
}

export interface TunnelReplyEnvelope {
	callId: string;
	status: number;
	body: string;
}

interface PendingCall {
	envelope: TunnelRequestEnvelope;
	resolve: (reply: TunnelReplyEnvelope) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface AgentSession {
	serverId: string;
	identity: string;
	connectedAt: number;
	lastSeenAt: number;
	queue: PendingCall[];
	inflight: Map<string, PendingCall>;
	waiter: {
		resolve: (envelope: TunnelRequestEnvelope | null) => void;
		timer: ReturnType<typeof setTimeout>;
	} | null;
}

const tunnelGlobal = globalThis as typeof globalThis & {
	__sysCraftAgentSessions?: Map<string, AgentSession>;
};

function sessions(): Map<string, AgentSession> {
	if (!tunnelGlobal.__sysCraftAgentSessions) {
		tunnelGlobal.__sysCraftAgentSessions = new Map();
	}
	return tunnelGlobal.__sysCraftAgentSessions;
}

export function signTunnelPayload(
	token: string,
	identity: string,
	method: string,
	path: string,
	timestamp: string,
	body: string,
): string {
	return createHmac('sha256', token)
		.update(`${method.toUpperCase()}\n${path}\n${timestamp}\n${identity}\n${body}`)
		.digest('hex');
}

export function verifyTunnelSignature(
	token: string,
	identity: string,
	method: string,
	path: string,
	timestamp: string | null,
	signature: string | null,
	body: string,
	nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
	if (
		!timestamp ||
		!signature ||
		!/^\d{10,12}$/.test(timestamp) ||
		!/^[a-f0-9]{64}$/.test(signature)
	)
		return false;
	const ts = Number.parseInt(timestamp, 10);
	if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 60) return false;
	const expected = signTunnelPayload(token, identity, method, path, timestamp, body);
	const left = Buffer.from(expected, 'hex');
	const right = Buffer.from(signature, 'hex');
	return left.length === right.length && timingSafeEqual(left, right);
}

const SESSION_EVICT_IDLE_MS = 15 * 60_000;

function evictIdleAgentSessions(now = Date.now()): void {
	const store = sessions();
	for (const [serverId, session] of store) {
		if (
			now - session.lastSeenAt > SESSION_EVICT_IDLE_MS &&
			!session.waiter &&
			session.queue.length === 0 &&
			session.inflight.size === 0
		) {
			store.delete(serverId);
		}
	}
}

export function registerAgentSession(serverId: string, identity: string) {
	evictIdleAgentSessions();
	const store = sessions();
	const existing = store.get(serverId);
	if (existing && existing.identity === identity) {
		existing.lastSeenAt = Date.now();
		return existing;
	}
	if (existing) disconnectAgentSession(serverId);
	const session: AgentSession = {
		serverId,
		identity,
		connectedAt: Date.now(),
		lastSeenAt: Date.now(),
		queue: [],
		inflight: new Map(),
		waiter: null,
	};
	store.set(serverId, session);
	return session;
}

export function disconnectAgentSession(serverId: string) {
	const store = sessions();
	const existing = store.get(serverId);
	if (!existing) return;
	store.delete(serverId);
	if (existing.waiter) {
		clearTimeout(existing.waiter.timer);
		existing.waiter.resolve(null);
		existing.waiter = null;
	}
	for (const call of existing.queue) {
		clearTimeout(call.timer);
		call.reject(new ControlError('agent_unavailable'));
	}
	for (const call of existing.inflight.values()) {
		clearTimeout(call.timer);
		call.reject(new ControlError('agent_unavailable'));
	}
	existing.queue.length = 0;
	existing.inflight.clear();
}

export function disconnectAllAgentSessions() {
	for (const serverId of [...sessions().keys()]) {
		disconnectAgentSession(serverId);
	}
}

export function isAgentConnected(serverId: string, maxIdleMs = 90_000): boolean {
	const session = sessions().get(serverId);
	return Boolean(session && Date.now() - session.lastSeenAt <= maxIdleMs);
}

export function connectedAgentIds(maxIdleMs = 90_000): string[] {
	const now = Date.now();
	evictIdleAgentSessions(now);
	return [...sessions().values()]
		.filter((session) => now - session.lastSeenAt <= maxIdleMs)
		.map((session) => session.serverId);
}

export async function pollTunnelRequest(
	serverId: string,
	identity: string,
	waitMs = 15_000,
): Promise<TunnelRequestEnvelope | null> {
	const session = registerAgentSession(serverId, identity);
	session.lastSeenAt = Date.now();
	const next = session.queue.shift();
	if (next) {
		session.inflight.set(next.envelope.callId, next);
		return next.envelope;
	}
	if (session.waiter) {
		clearTimeout(session.waiter.timer);
		session.waiter.resolve(null);
		session.waiter = null;
	}
	return new Promise<TunnelRequestEnvelope | null>((resolve) => {
		const timer = setTimeout(
			() => {
				if (session.waiter?.timer === timer) session.waiter = null;
				resolve(null);
			},
			Math.min(25_000, Math.max(50, waitMs)),
		);
		session.waiter = { resolve, timer };
	});
}

export function submitTunnelReply(
	serverId: string,
	identity: string,
	reply: TunnelReplyEnvelope,
): boolean {
	const session = sessions().get(serverId);
	if (!session || session.identity !== identity) return false;
	session.lastSeenAt = Date.now();
	const call = session.inflight.get(reply.callId);
	if (!call) return false;
	session.inflight.delete(reply.callId);
	clearTimeout(call.timer);
	call.resolve(reply);
	return true;
}

export async function dispatchTunnelRequest(
	serverId: string,
	identity: string,
	method: 'GET' | 'POST',
	path: string,
	headers: Record<string, string>,
	requestId: string,
	timeoutMs = 10_000,
	body?: string,
): Promise<TunnelReplyEnvelope> {
	const session = sessions().get(serverId);
	if (!session || session.identity !== identity || Date.now() - session.lastSeenAt > 90_000) {
		throw new ControlError('agent_unavailable', requestId);
	}
	if (session.queue.length + session.inflight.size >= 64) {
		throw new ControlError('agent_unavailable', requestId);
	}
	const callId = crypto.randomUUID();
	const envelope: TunnelRequestEnvelope = {
		callId,
		method,
		path,
		headers,
		body,
		issuedAt: Math.floor(Date.now() / 1000),
	};
	return new Promise<TunnelReplyEnvelope>((resolve, reject) => {
		const timer = setTimeout(
			() => {
				session.inflight.delete(callId);
				const index = session.queue.findIndex((entry) => entry.envelope.callId === callId);
				if (index >= 0) session.queue.splice(index, 1);
				reject(new ControlError('request_timeout', requestId));
			},
			Math.min(120_000, Math.max(50, timeoutMs)),
		);
		const pending: PendingCall = { envelope, resolve, reject, timer };
		if (session.waiter) {
			const waiter = session.waiter;
			session.waiter = null;
			clearTimeout(waiter.timer);
			session.inflight.set(callId, pending);
			waiter.resolve(envelope);
		} else {
			session.queue.push(pending);
		}
	});
}
