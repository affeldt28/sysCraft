// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { SearchableSelect } from './searchable-select';

afterEach(cleanup);

it('keeps an implicit wrapping label associated with the visible combobox', () => {
	render(
		<label>
			<span>Server</span>
			<SearchableSelect required value="" onChange={() => undefined}>
				<option value="">Choose server</option>
				<option value="production">Production</option>
			</SearchableSelect>
		</label>,
	);
	expect(screen.getByRole('combobox', { name: /^Server$/ })).toBeTruthy();
});
it('filters options, keeps the selected label, supports keyboard selection and resets search', async () => {
	function Example() {
		const [value, setValue] = useState('production');
		return (
			<SearchableSelect
				aria-label="Server"
				value={value}
				onChange={(event) => setValue(event.target.value)}
			>
				<option value="production">Production</option>
				<option value="staging">Staging</option>
			</SearchableSelect>
		);
	}
	render(<Example />);
	const user = userEvent.setup();
	const trigger = screen.getByRole('combobox', { name: 'Server' });
	await user.click(trigger);
	const search = screen.getByRole('textbox', { name: 'Search options' });
	await waitFor(() => expect(document.activeElement).toBe(search));
	await user.type(search, '  STAG');
	expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Staging']);
	expect(trigger.textContent).toContain('Production');
	await user.keyboard('{ArrowDown}{Enter}');
	expect(trigger.textContent).toContain('Staging');
	await user.click(trigger);
	expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
	await user.type(screen.getByRole('textbox'), 'missing');
	expect(screen.getByRole('status').textContent).toBe('No results found');
	await user.keyboard('{Escape}');
	expect(screen.queryByRole('listbox')).toBeNull();
	expect(trigger.textContent).toContain('Staging');
});

it('shows an empty-value placeholder and prevents selecting disabled options', async () => {
	function Example() {
		const [value, setValue] = useState('');
		return (
			<SearchableSelect
				aria-label="Server"
				value={value}
				onChange={(event) => setValue(event.target.value)}
			>
				<option value="">Select server</option>
				<option value="offline" disabled>
					Offline
				</option>
				<option value="production">Production</option>
			</SearchableSelect>
		);
	}
	render(<Example />);
	const user = userEvent.setup();
	const trigger = screen.getByRole('combobox', { name: 'Server' });
	expect(trigger.textContent).toContain('Select server');
	await user.click(trigger);
	const search = screen.getByRole('textbox', { name: 'Search options' });
	await user.type(search, 'Offline');
	expect(screen.getByRole('option', { name: 'Offline' }).getAttribute('aria-disabled')).toBe(
		'true',
	);
	await user.keyboard('{ArrowDown}{Enter}');
	expect(trigger.textContent).toContain('Select server');
	await user.clear(search);
	await user.type(search, 'Production');
	await user.keyboard('{ArrowDown}{Enter}');
	expect(trigger.textContent).toContain('Production');
});

it('preserves required validation and submitted form values', async () => {
	function Example() {
		const [value, setValue] = useState('');
		return (
			<form aria-label="Provisioning">
				<SearchableSelect
					name="server"
					required
					aria-label="Server"
					value={value}
					onChange={(event) => setValue(event.target.value)}
				>
					<option value="">Choose server</option>
					<option value="production">Production</option>
				</SearchableSelect>
			</form>
		);
	}
	render(<Example />);
	const form = screen.getByRole('form', { name: 'Provisioning' }) as HTMLFormElement;
	act(() => {
		expect(form.checkValidity()).toBe(false);
	});
	expect(screen.getByRole('alert').textContent).toBe('Choose an option.');
	expect(screen.getByRole('combobox', { name: 'Server' }).getAttribute('aria-invalid')).toBe(
		'true',
	);
	const user = userEvent.setup();
	await user.click(screen.getByRole('combobox', { name: 'Server' }));
	await user.type(screen.getByRole('textbox', { name: 'Search options' }), 'Production');
	await user.keyboard('{ArrowDown}{Enter}');
	expect(form.checkValidity()).toBe(true);
	expect(new FormData(form).get('server')).toBe('production');
	expect(screen.queryByRole('alert')).toBeNull();
});
