import '@tanstack/react-start/server-only';

interface Bucket {
	count: number;
	resetAt: number;
}

const MAX_KEYS = 4096;

export class FixedWindowRateLimiter {
	private readonly buckets = new Map<string, Bucket>();

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
	) {}

	check(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
		if (this.buckets.size >= MAX_KEYS) {
			for (const [entryKey, bucket] of this.buckets) {
				if (bucket.resetAt <= now) {
					this.buckets.delete(entryKey);
				}
			}
			if (this.buckets.size >= MAX_KEYS) {
				const oldest = this.buckets.keys().next().value;
				if (oldest !== undefined) this.buckets.delete(oldest);
			}
		}

		const current = this.buckets.get(key);
		if (!current || current.resetAt <= now) {
			this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
			return { allowed: true, retryAfterSeconds: 0 };
		}

		if (current.count >= this.limit) {
			const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
			return { allowed: false, retryAfterSeconds };
		}

		current.count += 1;
		return { allowed: true, retryAfterSeconds: 0 };
	}
}

const globals = globalThis as typeof globalThis & {
	__sysCraftRateLimiters?: Record<string, FixedWindowRateLimiter>;
};

export function agentRateLimit(
	scope: 'enroll' | 'heartbeat' | 'tunnel',
	headers: Headers,
): { allowed: boolean; retryAfterSeconds: number } {
	globals.__sysCraftRateLimiters ??= {
		enroll: new FixedWindowRateLimiter(10, 60_000),
		heartbeat: new FixedWindowRateLimiter(120, 60_000),
		tunnel: new FixedWindowRateLimiter(600, 60_000),
	};
	const agentId = headers.get('x-syscraft-agent-id')?.slice(0, 64) ?? '';
	const trustProxy = process.env.SYSCRAFT_TRUST_PROXY === '1';
	const forwarded = trustProxy
		? (headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '')
		: '';
	const realIp = trustProxy ? (headers.get('x-real-ip')?.trim() ?? '') : '';
	const clientKey = forwarded || realIp || agentId || 'default';
	return globals.__sysCraftRateLimiters[scope]!.check(`${scope}:${clientKey}`);
}

export function rateLimitedResponse(requestId: string, retryAfterSeconds: number): Response {
	return Response.json(
		{
			error: {
				code: 'rate_limited',
				message: 'Too many requests',
				requestId,
			},
		},
		{
			status: 429,
			headers: {
				'cache-control': 'no-store',
				'retry-after': String(retryAfterSeconds),
			},
		},
	);
}
