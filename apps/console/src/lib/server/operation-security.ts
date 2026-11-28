import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
export function payloadKey(secret: string) {
	if (secret.length < 32) throw new Error('A persistent BETTER_AUTH_SECRET is required');
	return createHash('sha256').update(`syscraft-operation-payload-v1:${secret}`).digest();
}
export function seal(value: unknown, secret = process.env.BETTER_AUTH_SECRET ?? '') {
	const iv = randomBytes(12),
		cipher = createCipheriv('aes-256-gcm', payloadKey(secret), iv);
	const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
	return [iv, cipher.getAuthTag(), bytes].map((v) => v.toString('base64url')).join('.');
}
export function unseal(value: string, secret = process.env.BETTER_AUTH_SECRET ?? ''): unknown {
	const [iv, tag, bytes] = value.split('.').map((v) => Buffer.from(v, 'base64url'));
	if (!iv || !tag || !bytes) throw new Error('Invalid operation payload');
	const cipher = createDecipheriv('aes-256-gcm', payloadKey(secret), iv);
	cipher.setAuthTag(tag);
	return JSON.parse(Buffer.concat([cipher.update(bytes), cipher.final()]).toString('utf8'));
}
export function fingerprint(value: unknown, secret = process.env.BETTER_AUTH_SECRET ?? '') {
	return createHmac('sha256', payloadKey(secret)).update(JSON.stringify(value)).digest('hex');
}
export function capability(
	token: string,
	identity: string,
	body: string,
	expires = String(Math.floor(Date.now() / 1000) + 45),
) {
	return {
		expires,
		signature: createHmac('sha256', token)
			.update(`${expires}\n${identity}\n${body}`)
			.digest('hex'),
	};
}
