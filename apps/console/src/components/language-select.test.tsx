// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setLocaleSpy = vi.fn();

vi.mock('@/paraglide/runtime', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/paraglide/runtime')>();
	return {
		...actual,
		setLocale: (next: 'en' | 'de', options?: { reload?: boolean }) => {
			setLocaleSpy(next, options);
			return actual.setLocale(next, { reload: false });
		},
	};
});

import { cookieName, setLocale } from '@/paraglide/runtime';
import { LanguageSelect } from './language-select';

function clearLocaleCookie() {
	document.cookie = `${cookieName}=; max-age=0; path=/`;
}

beforeEach(() => {
	setLocaleSpy.mockClear();
	clearLocaleCookie();
	void setLocale('en', { reload: false });
});

afterEach(() => {
	cleanup();
	clearLocaleCookie();
});

describe('LanguageSelect', () => {
	it('renders available locales and persists selection via Paraglide setLocale', async () => {
		const user = userEvent.setup();
		render(<LanguageSelect />);
		const select = screen.getByRole('combobox', {
			name: 'Language preference',
		}) as HTMLSelectElement;
		expect(select.value).toBe('en');

		await user.selectOptions(select, 'de');
		expect(setLocaleSpy).toHaveBeenCalledWith('de', undefined);
		expect(select.value).toBe('de');
	});
});
