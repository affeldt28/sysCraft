import { describe, expect, it } from 'vitest';
import { fetchAgentStatus } from './agent-client';
import { readAgentConfig } from './agent-config';

const env = { FERRIX_AGENT_URL: 'http://127.0.0.1:8081', FERRIX_AGENT_TOKEN: 'a'.repeat(64) };
const status = { api_version: 'v1', status: 'healthy', service: 'ferrix-agent', version: '0.1.0' };
function mock(response: Response): typeof fetch {
	return async () => response;
}
describe('agent boundary', () => {
	it('sends credentials only to the configured status endpoint', async () => {
		const request: typeof fetch = async (url, options) => {
			expect(String(url)).toBe('http://127.0.0.1:8081/api/v1/status');
			expect(options?.headers).toEqual({ Authorization: `Bearer ${env.FERRIX_AGENT_TOKEN}` });
			expect(options?.redirect).toBe('error');
			expect(options?.signal).toBeInstanceOf(AbortSignal);
			return Response.json(status);
		};
		expect(await fetchAgentStatus(env, request)).toEqual({ state: 'Connected', agent: status });
	});
	it('reports rejected credentials', async () => {
		for (const code of [401, 403])
			expect(await fetchAgentStatus(env, mock(new Response(null, { status: code })))).toEqual(
				{ state: 'Unauthorized' },
			);
	});
	it('handles unreachable, unsuccessful, malformed, and incompatible responses', async () => {
		const broken: typeof fetch = async () => {
			throw new TypeError('connection refused');
		};
		for (const request of [
			broken,
			mock(new Response(null, { status: 500 })),
			mock(new Response('invalid json')),
			mock(Response.json({ ...status, api_version: 'v2' })),
		]) {
			expect(await fetchAgentStatus(env, request)).toEqual({ state: 'Unavailable' });
		}
	});
	it('aborts stalled requests', async () => {
		const stalled: typeof fetch = async (_url, options) =>
			new Promise((_resolve, reject) => {
				options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
			});
		expect(await fetchAgentStatus(env, stalled, 10)).toEqual({ state: 'Unavailable' });
	});
	it('rejects missing credentials and unsafe endpoints', () => {
		expect(() => readAgentConfig({})).toThrow('FERRIX_AGENT_TOKEN');
		expect(() => readAgentConfig({ ...env, FERRIX_AGENT_TOKEN: 'weak' })).toThrow();
		expect(() => readAgentConfig({ ...env, FERRIX_AGENT_URL: 'file:///etc/passwd' })).toThrow();
		expect(() =>
			readAgentConfig({ ...env, FERRIX_AGENT_URL: 'http://user:pass@localhost' }),
		).toThrow();
	});
});
