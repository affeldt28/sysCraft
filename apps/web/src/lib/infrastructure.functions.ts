import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

const id = z.uuid();
const containerInput = z
	.object({ serverId: id, id: z.string().regex(/^[a-fA-F0-9]{12,64}$/) })
	.strict();
async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	const { requireAdmin } = await import('./server/authorization');
	const { failure, statuses } = await import('./server/errors');
	const { setResponseHeader, setResponseStatus } = await import('@tanstack/react-start/server');
	const requestId = crypto.randomUUID();
	const started = Date.now();
	setResponseHeader('cache-control', 'no-store');
	setResponseHeader('x-request-id', requestId);
	try {
		const user = await requireAdmin();
		const data = await fn(user.id, requestId);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: 'success' })}\n`,
		);
		return { data, error: null };
	} catch (error) {
		const result = failure(error, requestId);
		setResponseStatus(statuses[result.error.code]);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: result.error.code })}\n`,
		);
		return { data: null, ...result };
	}
}
export const getInfrastructure = createServerFn({ method: 'GET' }).handler(() =>
	run('infrastructure.overview', async (_, requestId) =>
		(await import('./server/infrastructure')).overview(requestId),
	),
);
export const getLiveServer = createServerFn({ method: 'GET' })
	.validator(id)
	.handler(({ data }) =>
		run('server.read', async (_, requestId) =>
			(await import('./server/infrastructure')).serverDetails(data, requestId),
		),
	);
export const registerServer = createServerFn({ method: 'POST' })
	.validator(z.unknown())
	.handler(({ data }) =>
		run('server.register', async (actor) =>
			(await import('./server/infrastructure')).register(data, actor),
		),
	);
export const getLiveContainer = createServerFn({ method: 'GET' })
	.validator(containerInput)
	.handler(({ data }) =>
		run('container.read', async (_, requestId) =>
			(await import('./server/infrastructure')).containerDetails(
				data.serverId,
				data.id,
				requestId,
			),
		),
	);
export const getLiveLogs = createServerFn({ method: 'POST' })
	.validator(containerInput.extend({ tail: z.number().int().min(1).max(500) }))
	.handler(({ data }) =>
		run('container.logs', async (actor, requestId) =>
			(await import('./server/infrastructure')).containerLogs(
				data.serverId,
				data.id,
				data.tail,
				actor,
				requestId,
			),
		),
	);
export const getPreferences = createServerFn({ method: 'GET' }).handler(() =>
	run('settings.read', async () => (await import('./server/infrastructure')).preferences()),
);
export const updatePreferences = createServerFn({ method: 'POST' })
	.validator(z.object({ appName: z.string().trim().min(1).max(80) }).strict())
	.handler(({ data }) =>
		run('settings.update', async (actor) =>
			(await import('./server/infrastructure')).saveSettings(data, actor),
		),
	);
