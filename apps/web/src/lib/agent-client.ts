import '@tanstack/react-start/server-only';
import { type AgentConnection, isAgentStatus } from '@ferrix/api-contract';
import { readAgentConfig } from './agent-config';

export async function fetchAgentStatus(
	env: Record<string, string | undefined>,
	request: typeof fetch = fetch,
	timeoutMs = 3000,
): Promise<AgentConnection> {
	const { url, token } = readAgentConfig(env);
	try {
		const response = await request(new URL('/api/v1/status', url), {
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(timeoutMs),
			redirect: 'error',
			cache: 'no-store',
		});
		if (response.status === 401 || response.status === 403) return { state: 'Unauthorized' };
		if (!response.ok) return { state: 'Unavailable' };
		const data: unknown = await response.json();
		return isAgentStatus(data) ? { state: 'Connected', agent: data } : { state: 'Unavailable' };
	} catch {
		return { state: 'Unavailable' };
	}
}
