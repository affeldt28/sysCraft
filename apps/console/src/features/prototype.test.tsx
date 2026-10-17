// @vitest-environment happy-dom

import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataTable, FeedbackProvider, useFeedback } from '@/components/shared/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { MockProvider } from '@/lib/mock/context';
import { MockService } from '@/lib/mock/service';
import { ResourceCreate } from './resources';
import { SettingsPage } from './settings';

function setup(children: ReactNode, service = new MockService()) {
	const route = createRootRoute({
		component: () => (
			<MockProvider service={service}>
				<FeedbackProvider>{children}</FeedbackProvider>
			</MockProvider>
		),
	});
	const router = createRouter({
		routeTree: route,
		history: createMemoryHistory({ initialEntries: ['/'] }),
	});
	render(<RouterProvider router={router} />);
	return service;
}
afterEach(cleanup);
describe('prototype interactions', () => {
	it('validates the website wizard, preserves previous steps and creates a resource', async () => {
		const service = setup(<ResourceCreate kind="websites" />);
		const user = userEvent.setup();
		await user.click(await screen.findByRole('button', { name: /Static website/ }));
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.click(screen.getByRole('button', { name: 'Next' }));
		expect(await screen.findByRole('alert')).toBeTruthy();
		await user.type(screen.getByLabelText(/Website name/), 'Wizard site');
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.type(screen.getByLabelText(/Primary domain/), 'wizard.example');
		await user.click(screen.getByRole('button', { name: 'Back' }));
		expect((screen.getByLabelText(/Website name/) as HTMLInputElement).value).toBe(
			'Wizard site',
		);
		await user.click(screen.getByRole('button', { name: 'Next' }));
		expect((screen.getByLabelText(/Primary domain/) as HTMLInputElement).value).toBe(
			'wizard.example',
		);
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.click(screen.getByRole('button', { name: 'Create mock website' }));
		await screen.findByText('Website created', {}, { timeout: 3000 });
		expect(service.list('websites').find((r) => r.name === 'Wizard site')?.config.domain).toBe(
			'wizard.example',
		);
	});
	it('searches, sorts, paginates and selects table rows', async () => {
		const rows = Array.from({ length: 8 }, (_, i) => ({ id: `row-${i}`, name: `Site ${i}` }));
		const user = userEvent.setup();
		setup(
			<DataTable
				rows={rows}
				columns={[{ key: 'name', label: 'Name', value: (r) => r.name }]}
				bulk={(ids) => <span>{ids.length} chosen</span>}
			/>,
		);
		await screen.findByText('Site 0');
		await user.click(screen.getByRole('button', { name: 'Next' }));
		expect(screen.getByText('Site 7')).toBeTruthy();
		await user.type(screen.getByLabelText('Search resources'), 'Site 3');
		expect(screen.getByText('Site 3')).toBeTruthy();
		expect(screen.queryByText('Site 7')).toBeNull();
		await user.click(screen.getByLabelText('Select Site 3'));
		expect(screen.getByText('1 chosen')).toBeTruthy();
		await user.click(screen.getByRole('button', { name: 'Clear search' }));
		await user.click(screen.getByRole('button', { name: 'Name' }));
		expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe(
			'descending',
		);
	});
	it('requires confirmation before deleting and supports cancelling', async () => {
		const service = new MockService();
		const user = userEvent.setup();
		function Delete() {
			const { confirm } = useFeedback();
			return (
				<button
					onClick={() =>
						confirm({
							title: 'Delete demo site?',
							message: 'Only demo data changes.',
							action: () => service.remove(['web-1']),
						})
					}
				>
					Delete record
				</button>
			);
		}
		setup(<Delete />, service);
		await user.click(await screen.findByRole('button', { name: 'Delete record' }));
		expect(service.get('web-1')).toBeDefined();
		await user.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(service.get('web-1')).toBeDefined();
		await user.click(screen.getByRole('button', { name: 'Delete record' }));
		await user.click(screen.getByRole('button', { name: 'Confirm' }));
		await waitFor(() => expect(service.get('web-1')).toBeUndefined());
	});
	it('saves general settings into shared session state', async () => {
		const service = setup(<SettingsPage tab="general" />);
		const user = userEvent.setup();
		const field = await screen.findByLabelText(/Application name/);
		await user.clear(field);
		await user.type(field, 'Studio panel');
		await user.click(screen.getByRole('button', { name: 'Save changes' }));
		await screen.findByText('Saved in demo state.');
		expect(service.getSnapshot().settings.appName).toBe('Studio panel');
	});
	it('keeps theme controls synchronized across the shell and appearance settings', async () => {
		document.documentElement.classList.remove('dark');
		const user = userEvent.setup();
		render(
			<>
				<ThemeToggle />
				<ThemeToggle />
			</>,
		);
		await user.click(screen.getAllByRole('button', { name: 'Use dark theme' })[0]!);
		await waitFor(() =>
			expect(screen.getAllByRole('button', { name: 'Use light theme' })).toHaveLength(2),
		);
		await user.click(screen.getAllByRole('button', { name: 'Use light theme' })[1]!);
		await waitFor(() =>
			expect(document.documentElement.classList.contains('dark')).toBe(false),
		);
	});
	it('uses the central server default and installed PHP versions in the website wizard', async () => {
		const service = new MockService();
		service.setDefaultPhp('php-2');
		setup(<ResourceCreate kind="websites" />, service);
		const user = userEvent.setup();
		await user.click(await screen.findByRole('button', { name: 'Next' }));
		await user.type(screen.getByLabelText(/Website name/), 'PHP demo');
		await user.click(screen.getByRole('button', { name: 'Next' }));
		await user.type(screen.getByLabelText(/Primary domain/), 'php-demo.example');
		await user.click(screen.getByRole('button', { name: 'Next' }));
		const select = screen.getByLabelText('PHP version');
		expect(select.textContent).toContain('8.3');
		await user.click(select);
		expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
			'Select an installed PHP version',
			'PHP 8.4',
			'PHP 8.3 · Default',
		]);
	});
	it('creates a logical database on a selected central instance without creating a container', async () => {
		const service = setup(<ResourceCreate kind="databases" />);
		const containers = structuredClone(service.list('containers'));
		const user = userEvent.setup();
		await user.type(await screen.findByLabelText(/Database name/), 'ui_shared');
		expect(screen.queryByLabelText('Database engine')).toBeNull();
		await user.click(screen.getByLabelText(/Central database server/));
		await user.type(screen.getByLabelText('Search options'), 'PostgreSQL');
		await user.click(screen.getByRole('option', { name: /PostgreSQL/ }));
		await user.click(screen.getByRole('button', { name: 'Create mock database' }));
		await screen.findByRole('heading', { name: 'Database created' }, { timeout: 3000 });
		expect(
			service.list('databases').find((database) => database.name === 'ui_shared'),
		).toMatchObject({
			serverId: 'srv-2',
			config: { databaseServerId: 'dbs-postgres', engine: 'PostgreSQL' },
		});
		expect(service.list('containers')).toEqual(containers);
	});
});
