import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { nextSecurityNotice } from './security-notifications';

it('groups continuing failures, respects cooldown and reopens a recovered warning', () => {
	const server = crypto.randomUUID();
	const start = new Date('2026-11-01T00:00:00Z');
	const first = nextSecurityNotice(null, server, 'Fixture', 'middleware', true, start)!;
	expect(first.read).toBe(false);
	const repeated = nextSecurityNotice(
		{ ...first, read: true },
		server,
		'Fixture',
		'middleware',
		true,
		new Date(start.getTime() + 60000),
	)!;
	expect(repeated.id).toBe(first.id);
	expect(repeated.read).toBe(true);
	expect(repeated.lastNotified).toBe(first.lastNotified);
	const reminder = nextSecurityNotice(
		repeated,
		server,
		'Fixture',
		'middleware',
		true,
		new Date(start.getTime() + 31 * 60000),
	)!;
	expect(reminder.read).toBe(false);
	const recovered = nextSecurityNotice(
		{ ...reminder, read: true },
		server,
		'Fixture',
		'middleware',
		false,
		new Date(start.getTime() + 32 * 60000),
	)!;
	expect(recovered.active).toBe(false);
	expect(recovered.read).toBe(true);
	expect(
		nextSecurityNotice(
			recovered,
			server,
			'Fixture',
			'middleware',
			true,
			new Date(start.getTime() + 33 * 60000),
		)?.read,
	).toBe(false);
	expect(nextSecurityNotice(null, server, 'Fixture', 'route', false, start)).toBeNull();
});

it('groups AppSec listener failures without claiming that recovery proves inspection', () => {
	const server = crypto.randomUUID();
	const first = nextSecurityNotice(null, server, 'Fixture', 'appsec', true)!;
	expect(first.title).toBe('AppSec inspection unavailable');
	expect(first.message).toContain('listening alone does not verify');
	const recovered = nextSecurityNotice(first, server, 'Fixture', 'appsec', false)!;
	expect(recovered.id).toBe(first.id);
	expect(recovered.active).toBe(false);
});

it('keeps an existing component warning when the agent cannot observe recovery', () => {
	const server = crypto.randomUUID();
	const first = nextSecurityNotice(null, server, 'Fixture', 'appsec', true)!;
	const unknown = nextSecurityNotice(first, server, 'Fixture', 'appsec', undefined);
	expect(unknown).toBe(first);
	expect(unknown?.active).toBe(true);
	expect(nextSecurityNotice(null, server, 'Fixture', 'appsec', undefined)).toBeNull();
});
