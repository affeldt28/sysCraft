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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTable, FeedbackProvider, useFeedback } from '@/components/shared/ui';
import { ThemeToggle } from '@/components/theme-toggle';

function setup(children: ReactNode) {
	const route = createRootRoute({
		component: () => <FeedbackProvider>{children}</FeedbackProvider>,
	});
	const router = createRouter({
		routeTree: route,
		history: createMemoryHistory({ initialEntries: ['/'] }),
	});
	render(<RouterProvider router={router} />);
}
afterEach(cleanup);
describe('shared UI interactions', () => {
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
		const remove = vi.fn();
		const user = userEvent.setup();
		function Delete() {
			const { confirm } = useFeedback();
			return (
				<button
					onClick={() =>
						confirm({
							title: 'Delete record?',
							message: 'This action removes the selected record.',
							action: remove,
						})
					}
				>
					Delete record
				</button>
			);
		}
		setup(<Delete />);
		await user.click(await screen.findByRole('button', { name: 'Delete record' }));
		expect(remove).not.toHaveBeenCalled();
		await user.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(remove).not.toHaveBeenCalled();
		await user.click(screen.getByRole('button', { name: 'Delete record' }));
		await user.click(screen.getByRole('button', { name: 'Confirm' }));
		await waitFor(() => expect(remove).toHaveBeenCalledOnce());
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
});
