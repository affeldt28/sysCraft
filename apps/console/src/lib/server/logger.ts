export type LogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_KEY =
	/^(?:.*(?:password|secret|authorization|cookie|pem|signature|credential).*|(?:.*[_-])?token|key|.*_key|apiKey|privateKey|signingKey)$/i;
const SAFE_KEY = /^(?:tokenFingerprint|keyId|idempotencyKey|labelKey|publicKeyHint)$/i;

export function redactLogValue(value: unknown, depth = 0): unknown {
	if (depth > 4) return '[truncated]';
	if (value === null || value === undefined) return value;
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}
	if (value instanceof Error) {
		return { name: value.name, message: value.message };
	}
	if (Array.isArray(value)) {
		return value.slice(0, 25).map((item) => redactLogValue(item, depth + 1));
	}
	if (typeof value === 'object') {
		const output: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (!SAFE_KEY.test(k) && SENSITIVE_KEY.test(k)) {
				output[k] = '[REDACTED]';
			} else {
				output[k] = redactLogValue(v, depth + 1);
			}
		}
		return output;
	}
	return String(value);
}

export function formatStructuredLog(
	level: LogLevel,
	component: string,
	message: string,
	fields: Record<string, unknown> = {},
): string {
	const safe = redactLogValue(fields) as Record<string, unknown>;
	return JSON.stringify({
		timestamp: new Date().toISOString(),
		level,
		component,
		message,
		...safe,
	});
}

export function logEvent(
	level: LogLevel,
	component: string,
	message: string,
	fields: Record<string, unknown> = {},
): void {
	const line = `${formatStructuredLog(level, component, message, fields)}\n`;
	if (level === 'error') {
		process.stderr.write(line);
	} else {
		process.stdout.write(line);
	}
}
