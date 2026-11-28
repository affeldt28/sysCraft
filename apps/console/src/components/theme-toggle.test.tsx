// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThemeSelect, ThemeToggle } from './theme-toggle';

let media: EventTarget & { matches: boolean };
beforeEach(() => {
	localStorage.clear();
	document.documentElement.classList.remove('dark');
	delete document.documentElement.dataset.themePreference;
	media = Object.assign(new EventTarget(), { matches: true });
	vi.stubGlobal('matchMedia', () => media);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('honors an existing light preference over the operating system', () => {
	localStorage.setItem('syscraft-theme', 'light');
	render(<ThemeSelect />);
	expect(document.documentElement.classList.contains('dark')).toBe(false);
	expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('light');
});

it('tracks system changes and persists an explicit selection across controls', async () => {
	render(
		<>
			<ThemeSelect />
			<ThemeToggle />
		</>,
	);
	expect(document.documentElement.classList.contains('dark')).toBe(true);
	act(() => {
		media.matches = false;
		media.dispatchEvent(new Event('change'));
	});
	expect(document.documentElement.classList.contains('dark')).toBe(false);
	await userEvent.setup().selectOptions(screen.getByRole('combobox'), 'dark');
	expect(localStorage.getItem('syscraft-theme')).toBe('dark');
	expect(screen.getByRole('button', { name: 'Use light theme' })).toBeTruthy();
	act(() => {
		media.dispatchEvent(new Event('change'));
	});
	expect(document.documentElement.classList.contains('dark')).toBe(true);
});

it('keeps theme switching usable when browser storage is unavailable', async () => {
	vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
		throw new Error('blocked');
	});
	vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
		throw new Error('blocked');
	});
	render(
		<>
			<ThemeSelect />
			<ThemeToggle />
		</>,
	);
	await userEvent.setup().selectOptions(screen.getByRole('combobox'), 'light');
	expect(document.documentElement.classList.contains('dark')).toBe(false);
	expect(screen.getByRole('button', { name: 'Use dark theme' })).toBeTruthy();
});

it('responds when another tab restores system preference', () => {
	localStorage.setItem('syscraft-theme', 'light');
	render(<ThemeSelect />);
	act(() => {
		localStorage.setItem('syscraft-theme', 'system');
		window.dispatchEvent(new StorageEvent('storage', { key: 'syscraft-theme' }));
	});
	expect(document.documentElement.classList.contains('dark')).toBe(true);
	expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('system');
});
