export interface AgentStatus {
	api_version: 'v1';
	status: 'healthy';
	service: 'ferrix-agent';
	version: string;
}
export interface ApiError {
	error: { code: string; message: string };
}
export type AgentConnection =
	| { state: 'Connected'; agent: AgentStatus }
	| { state: 'Unavailable' | 'Unauthorized'; agent?: never };
export function isAgentStatus(value: unknown): value is AgentStatus {
	if (typeof value !== 'object' || value === null) return false;
	const data = value as Record<string, unknown>;
	return (
		data.api_version === 'v1' &&
		data.status === 'healthy' &&
		data.service === 'ferrix-agent' &&
		typeof data.version === 'string'
	);
}
