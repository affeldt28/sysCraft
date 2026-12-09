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

it('tracks CrowdSec, LAPI, enforcement, deployment failure and repeated failure alerts per server', () => {
	const serverA = crypto.randomUUID();
	const serverB = crypto.randomUUID();
	const now = new Date('2026-12-01T10:00:00Z');
	const crowdsec = nextSecurityNotice(
		null,
		serverA,
		'Server A',
		'crowdsec_unavailable',
		true,
		now,
	)!;
	const lapi = nextSecurityNotice(null, serverA, 'Server A', 'lapi_unavailable', true, now)!;
	const disabled = nextSecurityNotice(
		null,
		serverB,
		'Server B',
		'enforcement_disabled',
		true,
		now,
	)!;
	const deployFail = nextSecurityNotice(
		null,
		serverA,
		'Server A',
		'policy_deployment_failed',
		true,
		now,
	)!;
	const repeated = nextSecurityNotice(null, serverA, 'Server A', 'repeated_failures', true, now)!;
	expect(crowdsec.severity).toBe('critical');
	expect(lapi.severity).toBe('critical');
	expect(disabled.severity).toBe('warning');
	expect(deployFail.severity).toBe('critical');
	expect(repeated.severity).toBe('critical');
	expect(crowdsec.id).not.toBe(disabled.id);
	expect(crowdsec.serverId).toBe(serverA);
	expect(disabled.serverId).toBe(serverB);
	expect(
		nextSecurityNotice(deployFail, serverA, 'Server A', 'policy_deployment_failed', false, now)
			?.active,
	).toBe(false);
});
