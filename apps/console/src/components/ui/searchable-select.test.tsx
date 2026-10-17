// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { SearchableSelect } from './searchable-select';

afterEach(cleanup);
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
