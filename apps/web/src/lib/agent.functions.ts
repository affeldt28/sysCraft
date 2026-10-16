import { createServerFn } from '@tanstack/react-start';

export const getAgentStatus = createServerFn({ method: 'GET' }).handler(async () => {
	const { fetchAgentStatus } = await import('./agent-client');
	return fetchAgentStatus(process.env);
});
