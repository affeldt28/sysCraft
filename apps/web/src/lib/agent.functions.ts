import { createServerFn } from '@tanstack/react-start';

export const getAgentStatus = createServerFn({ method: 'GET' }).handler(async () => {
	if (!process.env.FERRIX_AGENT_TOKEN) return { state: 'Unavailable' as const };
	const { fetchAgentStatus } = await import('./agent-client');
	return fetchAgentStatus(process.env);
});
