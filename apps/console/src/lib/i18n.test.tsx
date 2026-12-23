// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LanguageSelect } from '@/components/language-select';
import { Badge, translateStatus } from '@/components/shared/ui';
import { DockerLogs } from '@/features/docker-logs';
import { formatDateTime, formatDuration, formatRelativeTime } from '@/lib/format';
import { m } from '@/paraglide/messages';
import { cookieName, getLocale, setLocale } from '@/paraglide/runtime';

function clearLocaleCookie() {
	document.cookie = `${cookieName}=; max-age=0; path=/`;
}

function loadMessages(locale: 'en' | 'de'): Record<string, string> {
	const raw = JSON.parse(
		readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
	) as Record<string, unknown>;
	const entries: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (key === '$schema') continue;
		if (typeof value !== 'string') {
			throw new Error(`Expected string message for ${locale}.${key}`);
		}
		entries[key] = value;
	}
	return entries;
}

function extractPlaceholders(message: string): string[] {
	return [...message.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]!).sort();
}

afterEach(() => {
	cleanup();
	clearLocaleCookie();
	void setLocale('en', { reload: false });
});

describe('Paraglide i18n messages and German locale behavior', () => {
	it('maintains identical keys, non-empty values, and matching parameters between en and de', () => {
		const en = loadMessages('en');
		const de = loadMessages('de');
		const enKeys = Object.keys(en).sort();
		const deKeys = Object.keys(de).sort();
		expect(deKeys).toEqual(enKeys);

		for (const key of enKeys) {
			const enValue = en[key]!;
			const deValue = de[key]!;
			expect(enValue.trim().length, `empty en.${key}`).toBeGreaterThan(0);
			expect(deValue.trim().length, `empty de.${key}`).toBeGreaterThan(0);
			expect(extractPlaceholders(deValue), `placeholder mismatch for ${key}`).toEqual(
				extractPlaceholders(enValue),
			);
		}
	});

	it('switches to German locale, persists cookie, translates shared UI and formatters, and preserves semantic Badge tones', () => {
		clearLocaleCookie();
		void setLocale('de', { reload: false });
		expect(getLocale()).toBe('de');
		expect(document.cookie).toContain(`${cookieName}=de`);
		expect(m.auth_title()).toBe('Bei SysCraft anmelden');

		const now = new Date('2026-12-17T10:00:00.000Z').getTime();
		expect(formatRelativeTime('2026-12-17T09:59:40.000Z', now)).toBe('Gerade eben');
		expect(formatRelativeTime('2026-12-17T09:55:00.000Z', now)).toBe('vor 5 Min.');
		expect(formatDuration(135_000)).toBe('2 Min. 15 Sek.');
		expect(formatDateTime(null)).toBe('Nie');
		expect(formatDateTime('2026-12-17T10:00:00.000Z')).toBe(
			new Date('2026-12-17T10:00:00.000Z').toLocaleString('de'),
		);

		expect(translateStatus('Protected')).toBe('Geschützt');
		expect(translateStatus('Configured')).toBe('Konfiguriert');
		expect(translateStatus('Interrupted')).toBe('Unterbrochen');

		render(
			<div>
				<Badge status="Running" />
				<Badge status="Failed" />
				<Badge status="Protected" />
				<Badge status="Configured" />
			</div>,
		);
		expect(screen.getByText('Läuft').className).toContain('text-success');
		expect(screen.getByText('Fehlgeschlagen').className).toContain('text-destructive');
		expect(screen.getByText('Geschützt')).toBeTruthy();
		expect(screen.getByText('Konfiguriert').className).toContain('text-success');
	});

	it('renders LanguageSelect and DockerLogs in German when locale cookie is set to de', () => {
		clearLocaleCookie();
		void setLocale('de', { reload: false });
		render(
			<div>
				<LanguageSelect />
				<DockerLogs serverId="server" id="container" />
			</div>,
		);
		const select = screen.getByRole<HTMLSelectElement>('combobox', {
			name: 'Spracheinstellung',
		});
		expect(select.value).toBe('de');
		expect(screen.getByText('Live-Container-Protokolle')).toBeTruthy();
		expect(screen.getByText('Pausiert')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Protokollen folgen' })).toBeTruthy();
	});
});
