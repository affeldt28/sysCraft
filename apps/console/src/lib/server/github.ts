import '@tanstack/react-start/server-only';
import { createHash, createHmac, createSign, randomBytes, timingSafeEqual } from 'node:crypto';
import type { githubDeploymentSchema } from '@syscraft/api-contract';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { database } from './db';
import { operations, settings, websites } from './db/schema';
import { ControlError } from './errors';
import { seal, unseal } from './operation-security';

type App = { id: number; slug: string; pem: string; webhookSecret: string; actor: string };
const appKey = 'github-app';
const apiOrigin = 'https://api.github.com';
export function publicOrigin() {
	const url = new URL(process.env.BETTER_AUTH_URL ?? '');
	if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password)
		throw new ControlError('validation_error');
	return url.origin;
}
async function api(path: string, token?: string, body?: unknown) {
	const response = await fetch(`${apiOrigin}${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: {
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'SysCraft',
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		redirect: 'error',
		signal: AbortSignal.timeout(15000),
	});
	if (!response.ok)
		throw new ControlError(response.status === 404 ? 'not_found' : 'validation_error');
	return response.json();
}
async function app(): Promise<App | null> {
	const [row] = await database().db.select().from(settings).where(eq(settings.key, appKey));
	return typeof row?.value.encrypted === 'string' ? (unseal(row.value.encrypted) as App) : null;
}
export function appJwt(value: Pick<App, 'id' | 'pem'>) {
	const now = Math.floor(Date.now() / 1000);
	const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(
		JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(value.id) }),
	).toString('base64url');
	const data = `${header}.${payload}`;
	return `${data}.${createSign('RSA-SHA256').update(data).sign(value.pem, 'base64url')}`;
}
async function pruneExpiredGithubStates() {
	const db = database().db;
	const rows = await db
		.select({ key: settings.key, value: settings.value })
		.from(settings)
		.where(like(settings.key, 'github-state:%'));
	const now = Date.now();
	const expired = rows.filter((row) => !(Number(row.value.expires) >= now)).map((row) => row.key);
	if (expired.length > 0) {
		await db.delete(settings).where(inArray(settings.key, expired));
	}
}
async function pending(actor: string, kind: 'manifest' | 'install') {
	await pruneExpiredGithubStates();
	const state = randomBytes(32).toString('hex');
	await database()
		.db.insert(settings)
		.values({
			key: `github-state:${state}`,
			value: { actor, kind, expires: Date.now() + 15 * 60000 },
		});
	return state;
}
async function consume(state: string, actor: string, kind: string) {
	if (!/^[a-f0-9]{64}$/.test(state)) throw new ControlError('forbidden');
	const [row] = await database()
		.db.delete(settings)
		.where(eq(settings.key, `github-state:${state}`))
		.returning();
	await pruneExpiredGithubStates();
	if (
		!row ||
		row.value.actor !== actor ||
		row.value.kind !== kind ||
		Number(row.value.expires) < Date.now()
	)
		throw new ControlError('forbidden');
}
export async function githubStatus() {
	const value = await app();
	if (!value)
		return {
			configured: false,
			slug: '',
			installations: [] as { id: number; account: string }[],
		};
	const installations: { id: number; account: string }[] = [];
	for (let page = 1; page <= 20; page++) {
		const rows = await api(`/app/installations?per_page=100&page=${page}`, appJwt(value));
		for (const row of rows)
			if (!row.suspended_at) installations.push({ id: row.id, account: row.account.login });
		if (rows.length < 100) break;
	}
	return { configured: true, slug: value.slug, installations };
}
export async function beginGithub(actor: string, organization?: string) {
	if (await app()) throw new ControlError('conflict');
	const origin = publicOrigin(),
		state = await pending(actor, 'manifest');
	return {
		action: organization
			? `https://github.com/organizations/${organization}/settings/apps/new?state=${state}`
			: `https://github.com/settings/apps/new?state=${state}`,
		manifest: JSON.stringify({
			name: `SysCraft ${new URL(origin).hostname}`.slice(0, 34),
			url: origin,
			redirect_url: `${origin}/api/github/callback`,
			setup_url: `${origin}/settings/api`,
			public: false,
			hook_attributes: { url: `${origin}/api/github/webhook`, active: true },
			default_permissions: { contents: 'read', metadata: 'read' },
			default_events: ['push'],
		}),
	};
}
export async function completeGithub(code: string, state: string, actor: string) {
	await consume(state, actor, 'manifest');
	if (!/^[a-zA-Z0-9_-]{1,200}$/.test(code)) throw new ControlError('validation_error');
	const converted = await api(`/app-manifests/${code}/conversions`, undefined, {});
	if (
		!Number.isSafeInteger(converted.id) ||
		!/^[a-z0-9-]+$/.test(converted.slug) ||
		!converted.pem ||
		!converted.webhook_secret
	)
		throw new ControlError('validation_error');
	await database()
		.db.insert(settings)
		.values({
			key: appKey,
			value: {
				encrypted: seal({
					id: converted.id,
					slug: converted.slug,
					pem: converted.pem,
					webhookSecret: converted.webhook_secret,
					actor,
				} satisfies App),
			},
		});
}
export async function installationUrl(_actor: string) {
	const value = await app();
	if (!value) throw new ControlError('not_found');
	return `https://github.com/apps/${value.slug}/installations/new`;
}
async function installationToken(installationId: number, repositoryId?: number) {
	const value = await app();
	if (!value) throw new ControlError('not_found');
	const installation = await api(`/app/installations/${installationId}`, appJwt(value));
	if (installation.app_id !== value.id || installation.suspended_at)
		throw new ControlError('forbidden');
	const result = await api(`/app/installations/${installationId}/access_tokens`, appJwt(value), {
		permissions: { contents: 'read', metadata: 'read' },
		...(repositoryId ? { repository_ids: [repositoryId] } : {}),
	});
	return result.token as string;
}
export async function githubRepositories(installationId: number) {
	const token = await installationToken(installationId);
	const rows: { id: number; name: string; branch: string; private: boolean }[] = [];
	for (let page = 1; page <= 20; page++) {
		const result = await api(`/installation/repositories?per_page=100&page=${page}`, token);
		for (const repository of result.repositories)
			rows.push({
				id: repository.id,
				name: repository.full_name,
				branch: repository.default_branch,
				private: repository.private,
			});
		if (result.repositories.length < 100) break;
	}
	return rows;
}
export async function repositoryToken(config: z.infer<typeof githubDeploymentSchema>) {
	const token = await installationToken(config.installation_id, config.repository_id);
	const repository = await api(`/repos/${config.repository}`, token);
	if (repository.id !== config.repository_id) throw new ControlError('forbidden');
	return token;
}
export function verifyWebhook(raw: string, signature: string, secret: string) {
	if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
	const expected = createHmac('sha256', secret).update(raw).digest();
	return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}
export async function githubWebhook(request: Request) {
	const value = await app();
	if (!value) return new Response('Not configured', { status: 404 });
	if (Number(request.headers.get('content-length') ?? 0) > 2_000_000)
		return new Response(null, { status: 413 });
	const reader = request.body?.getReader();
	if (!reader) return new Response(null, { status: 400 });
	const chunks: Uint8Array[] = [];
	let size = 0;
	while (true) {
		const { done, value: chunk } = await reader.read();
		if (done) break;
		size += chunk.length;
		if (size > 2_000_000) {
			await reader.cancel();
			return new Response(null, { status: 413 });
		}
		chunks.push(chunk);
	}
	const raw = Buffer.concat(chunks).toString('utf8');
	if (!verifyWebhook(raw, request.headers.get('x-hub-signature-256') ?? '', value.webhookSecret))
		return new Response(null, { status: 401 });
	if (request.headers.get('x-github-event') !== 'push')
		return new Response(null, { status: 204 });
	const delivery = request.headers.get('x-github-delivery') ?? '';
	if (!/^[a-zA-Z0-9-]{1,100}$/.test(delivery)) return new Response(null, { status: 400 });
	const event = JSON.parse(raw);
	if (event.deleted) return new Response(null, { status: 204 });
	const rows = await database()
		.db.select()
		.from(websites)
		.where(
			and(
				sql`${websites.type} IN ('github-static', 'github-compose')`,
				sql`${websites.desiredState} <> 'deleted'`,
			),
		);
	for (const row of rows) {
		const github = row.runtime.github;
		if (
			!github?.auto_deploy ||
			github.repository_id !== event.repository?.id ||
			github.installation_id !== event.installation?.id ||
			event.ref !== `refs/heads/${github.branch}`
		)
			continue;
		const hex = createHash('sha256').update(`${row.id}:${delivery}`).digest('hex');
		const key = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
		await database()
			.db.insert(settings)
			.values({
				key: `github-push:${row.id}`,
				value: { site: row.id, delivery: key, actor: value.actor },
				updatedAt: new Date(0),
			})
			.onConflictDoUpdate({
				target: settings.key,
				set: {
					value: { site: row.id, delivery: key, actor: value.actor },
					updatedAt: new Date(0),
				},
			});
	}
	(await import('./operations')).ensureWorker();
	return new Response(null, { status: 202 });
}

// Coalesce pushes per website and persist them while an earlier deployment is busy.
export async function drainGithubPushes() {
	const pending = await database()
		.db.select()
		.from(settings)
		.where(
			sql`${settings.key} LIKE 'github-push:%'
				AND ${settings.updatedAt} < NOW() - INTERVAL '30 seconds'
				AND NOT EXISTS (SELECT 1 FROM ${operations}
					WHERE ${operations.resourceId} = ${settings.value}->>'site'
					AND (${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention}))`,
		)
		.limit(2);
	for (const item of pending) {
		const { site, delivery, actor } = item.value;
		if (typeof site !== 'string' || typeof delivery !== 'string' || typeof actor !== 'string')
			continue;
		const [row] = await database().db.select().from(websites).where(eq(websites.id, site));
		if (!row || row.desiredState === 'deleted' || !row.runtime.github?.auto_deploy) {
			await database().db.delete(settings).where(eq(settings.key, item.key));
			continue;
		}
		const [busy] = await database()
			.db.select({ id: operations.id })
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, site),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
				),
			);
		if (busy) continue;
		await database()
			.db.update(settings)
			.set({ updatedAt: new Date() })
			.where(eq(settings.key, item.key));
		try {
			await (await import('./websites')).commandWebsite(
				{
					id: site,
					idempotencyKey: delivery,
					command: 'redeploy',
					purgeData: false,
					purgeDatabase: false,
					acknowledgeNoBackup: false,
				},
				actor,
			);
			await database()
				.db.delete(settings)
				.where(
					and(
						eq(settings.key, item.key),
						sql`${settings.value}->>'delivery' = ${delivery}`,
					),
				);
		} catch {
			// Keep the delivery durable while GitHub or the selected agent is unavailable.
		}
	}
}
