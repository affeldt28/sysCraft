// @vitest-environment happy-dom
import { securityPolicySchema } from '@syscraft/api-contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ hosts: [] as unknown[], mutate: vi.fn() }));
vi.mock('@/lib/security.functions', () => ({
	getSecurityOverview: async () => ({ data: mocks.hosts, error: null }),
	mutateSecurity: mocks.mutate,
}));
vi.mock('@/lib/websites.functions', () => ({
	getWebsites: async () => ({ data: [], error: null }),
}));

import { SecurityPolicyEditor } from './security-policy';

afterEach(cleanup);
it('compares a preset to the actual saved policy and requires explicit review before dispatch', async () => {
	const user = userEvent.setup();
	mocks.mutate.mockReset();
	mocks.hosts = [
		{
			serverId: crypto.randomUUID(),
			name: 'Review fixture',
			managed: {
				configuration: {
					revision: 4,
					protect_all: false,
					protected_sites: [],
					exclusions: [],
					policy: securityPolicySchema.parse({
						name: 'Existing',
						remediation: true,
						appsec: 'disabled',
						failurePolicy: 'closed',
						trustedProxyNetworks: [],
						secureHeaders: false,
					}),
				},
			},
		},
	];
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<SecurityPolicyEditor />
		</QueryClientProvider>,
	);
	await user.click(screen.getByRole('combobox', { name: 'Policy server' }));
	await user.click(await screen.findByRole('option', { name: 'Review fixture' }));
	await user.click(screen.getByRole('combobox', { name: 'Policy preset' }));
	await user.click(screen.getByRole('option', { name: 'Standard' }));
	await user.click(screen.getByRole('button', { name: 'Review changes' }));
	await screen.findByRole('heading', { name: 'Review proposed change' });
	await user.type(screen.getByRole('textbox', { name: 'Search resources' }), 'Safe headers');
	const row = screen.getByRole('row', { name: /Safe headers/ });
	expect(
		within(row)
			.getAllByRole('cell')
			.map((cell) => cell.textContent),
	).toEqual(['Safe headers', 'false', 'true']);
	expect(
		(screen.getByRole('button', { name: 'Apply reviewed policy' }) as HTMLButtonElement)
			.disabled,
	).toBe(true);
	expect(mocks.mutate).not.toHaveBeenCalled();
});
