// @vitest-environment happy-dom

import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	Badge,
	ConfirmPhraseDialog,
	ConfirmPhrasePanel,
	CopyButton,
	DataTable,
	FeedbackProvider,
	FieldsForm,
	FormField,
	useFeedback,
} from '@/components/shared/ui';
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
afterEach(() => {
	vi.useRealTimers();
	cleanup();
});
describe('shared UI interactions', () => {
	it('searches, sorts, paginates and selects table rows and evaluates row actions once per row', async () => {
		const rows = Array.from({ length: 12 }, (_, i) => ({ id: `row-${i}`, name: `Site ${i}` }));
		const buildActions = vi.fn((row: { id: string; name: string }) => [
			{ label: `Inspect ${row.name}`, onClick: () => undefined },
		]);
		const user = userEvent.setup();
		setup(
			<DataTable
				rows={rows}
				columns={[{ key: 'name', label: 'Name', value: (r) => r.name }]}
				bulk={(ids) => <span>{ids.length} chosen</span>}
				actions={buildActions}
			/>,
		);
		await screen.findByText('Site 0');
		expect(buildActions).toHaveBeenCalledTimes(10);
		await user.click(screen.getByRole('button', { name: 'Next' }));
		expect(screen.getByText('Site 8')).toBeTruthy();
		await user.type(screen.getByLabelText('Search resources'), 'Site 3');
		expect(screen.getByText('Site 3')).toBeTruthy();
		expect(screen.queryByText('Site 8')).toBeNull();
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

	it('renders typed toasts with persistent error alerts and auto-dismissing success notices', () => {
		function ToastTrigger() {
			const { notify, notifyError } = useFeedback();
			return (
				<div>
					<button type="button" onClick={() => notify('Saved item', 'success')}>
						Success toast
					</button>
					<button type="button" onClick={() => notifyError('Connection lost')}>
						Error toast
					</button>
				</div>
			);
		}
		render(
			<FeedbackProvider>
				<ToastTrigger />
			</FeedbackProvider>,
		);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole('button', { name: 'Success toast' }));
		fireEvent.click(screen.getByRole('button', { name: 'Error toast' }));
		expect(screen.getByRole('status').textContent).toContain('Saved item');
		expect(screen.getByRole('alert').textContent).toContain('Connection lost');

		act(() => {
			vi.advanceTimersByTime(5100);
		});
		expect(screen.queryByText('Saved item')).toBeNull();
		expect(screen.getByRole('alert').textContent).toContain('Connection lost');
	});

	it('maps semantic Badge statuses and optional tones and supports FieldsForm resync and Reset', async () => {
		const user = userEvent.setup();
		const { rerender } = render(
			<div>
				<Badge status="Succeeded" />
				<Badge status="Disabled" />
				<Badge status="Custom" tone="info" />
				<FieldsForm
					fields={[{ name: 'title', label: 'Title' }]}
					initial={{ title: 'First' }}
					onSave={vi.fn()}
				/>
			</div>,
		);
		expect(screen.getByText('Succeeded').className).toContain('text-success');
		expect(screen.getByText('Disabled').className).toContain('text-muted-foreground');
		expect(screen.getByText('Custom').className).toContain('text-info');

		// Clean initial prop updates resync input value
		rerender(
			<div>
				<Badge status="Succeeded" />
				<Badge status="Disabled" />
				<Badge status="Custom" tone="info" />
				<FieldsForm
					fields={[{ name: 'title', label: 'Title' }]}
					initial={{ title: 'Updated from server' }}
					onSave={vi.fn()}
				/>
			</div>,
		);
		const input = screen.getByLabelText('Title') as HTMLInputElement;
		expect(input.value).toBe('Updated from server');

		// Editing makes the form dirty and shows Reset button; Reset restores initial
		await user.type(input, ' draft');
		expect(input.value).toBe('Updated from server draft');
		await user.click(screen.getByRole('button', { name: 'Reset' }));
		expect(input.value).toBe('Updated from server');
		expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
	});

	it('associates implicit FormField labels and resets CopyButton when value changes', async () => {
		const user = userEvent.setup();
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText },
		});
		const { rerender } = render(
			<div>
				<FormField label="Site domain" hint="Lowercase FQDN">
					<input type="text" defaultValue="example.com" />
				</FormField>
				<CopyButton value="secret-1" label="Copy password" copiedLabel="Password copied" />
			</div>,
		);
		expect((screen.getByLabelText('Site domain') as HTMLInputElement).value).toBe(
			'example.com',
		);
		const copyBtn = screen.getByRole('button', { name: 'Copy password' });
		await user.click(copyBtn);
		expect(writeText).toHaveBeenCalledWith('secret-1');
		expect(screen.getByRole('button', { name: 'Password copied' })).toBeTruthy();

		// Changing value clears copied state automatically
		rerender(
			<div>
				<FormField label="Site domain" hint="Lowercase FQDN">
					<input type="text" defaultValue="example.com" />
				</FormField>
				<CopyButton value="secret-2" label="Copy password" copiedLabel="Password copied" />
			</div>,
		);
		expect(screen.getByRole('button', { name: 'Copy password' })).toBeTruthy();
	});

	it('enforces phrase matching, optional mismatch errors, and Escape cancellation in ConfirmPhraseDialog', async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onMismatchConfirm = vi.fn();
		const onOpenChange = vi.fn();
		const { rerender } = render(
			<ConfirmPhrasePanel
				phrase="Shared PostgreSQL"
				confirmLabel="Confirm operation"
				mismatchMessage="Instance name does not match"
				onConfirm={onMismatchConfirm}
			/>,
		);

		const mismatchInput = screen.getByLabelText('Type Shared PostgreSQL to confirm');
		await user.type(mismatchInput, 'wrong');
		await user.click(screen.getByRole('button', { name: 'Confirm operation' }));
		expect(screen.getByRole('alert').textContent).toContain('Instance name does not match');
		expect(onMismatchConfirm).not.toHaveBeenCalled();

		rerender(
			<ConfirmPhraseDialog
				open
				onOpenChange={onOpenChange}
				title="Remove site"
				phrase="alpha-site"
				acknowledgeLabel="I understand this is permanent"
				confirmLabel="Delete site"
				onConfirm={onConfirm}
			/>,
		);

		const dialogBtn = screen.getByRole('button', { name: 'Delete site' }) as HTMLButtonElement;
		expect(dialogBtn.disabled).toBe(true);
		await user.click(screen.getByLabelText('I understand this is permanent'));
		await user.type(screen.getByLabelText('Type alpha-site to confirm'), 'alpha-site');
		expect(dialogBtn.disabled).toBe(false);
		await user.click(dialogBtn);
		expect(onConfirm).toHaveBeenCalledWith('alpha-site');

		await user.keyboard('{Escape}');
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});
