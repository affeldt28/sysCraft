import { createServerFn } from '@tanstack/react-start';
export const getAgentStatus = createServerFn({ method: 'GET' }).handler(async () => {
	const { dataMode } = await import('./runtime');
	if (dataMode(process.env) === 'demo') return { state: 'Unavailable' as const };
	const { requireAdmin } = await import('./server/authorization');
	await requireAdmin();
	const { agentQuery } = await import('./server/agent');
	const { agentIdentitySchema } = await import('@syscraft/api-contract');
	try {
		return {
			state: 'Connected' as const,
			agent: await agentQuery(
				'local',
				'/api/v1/status',
				agentIdentitySchema,
				crypto.randomUUID(),
			),
		};
	} catch {
		return { state: 'Unavailable' as const };
	}
});
