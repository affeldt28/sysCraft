import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { keys, unwrap } from './providers';

it('surfaces infrastructure failures with their request IDs', () => {
	expect(() =>
		unwrap({ data: null, error: { code: 'agent_unavailable', requestId: 'request-test' } }),
	).toThrow('agent unavailable · Request request-test');
});
it('caches identical query keys, isolates servers and invalidates after updates', async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: 15000, retry: false } },
	});
	const queryFn = vi.fn(async () => ({ status: 'Connected' }));
	const options = { queryKey: keys.server('server-a'), queryFn };
	await client.fetchQuery(options);
	await client.fetchQuery(options);
	expect(queryFn).toHaveBeenCalledTimes(1);
	await client.fetchQuery({ ...options, queryKey: keys.server('server-b') });
	expect(queryFn).toHaveBeenCalledTimes(2);
	await client.invalidateQueries({ queryKey: keys.server('server-a') });
	await client.fetchQuery(options);
	expect(queryFn).toHaveBeenCalledTimes(3);
	client.clear();
});
