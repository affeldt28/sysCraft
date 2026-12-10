import {
	checkAgentCompatibility,
	compareSemver,
	isPrerelease,
	parseSemver,
	SYSCRAFT_CHANNEL,
	SYSCRAFT_COMPATIBILITY,
	SYSCRAFT_VERSION,
} from '@syscraft/api-contract';
import { describe, expect, it } from 'vitest';

describe('unified versioning and compatibility', () => {
	it('parses and compares semantic versions including pre-releases', () => {
		expect(parseSemver('1.0.0-rc.1')).toEqual({
			major: 1,
			minor: 0,
			patch: 0,
			prerelease: ['rc', '1'],
		});
		expect(isPrerelease('1.0.0-rc.1')).toBe(true);
		expect(isPrerelease('1.0.0')).toBe(false);
		expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBe(1);
		expect(compareSemver('1.0.0-rc.2', '1.0.0-rc.1')).toBe(1);
		expect(compareSemver('1.0.0-alpha.1', '1.0.0-rc.1')).toBe(-1);
		expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
	});

	it('rejects incompatible protocol versions and outdated agent versions', () => {
		expect(SYSCRAFT_VERSION).toBe(SYSCRAFT_COMPATIBILITY.version);
		expect(['stable', 'prerelease']).toContain(SYSCRAFT_CHANNEL);

		expect(checkAgentCompatibility('v1', SYSCRAFT_VERSION).compatible).toBe(true);
		expect(checkAgentCompatibility('v1', '0.1.0').compatible).toBe(true);

		const badProto = checkAgentCompatibility('v2', SYSCRAFT_VERSION);
		expect(badProto.compatible).toBe(false);
		expect(badProto.reason).toContain('protocol');

		const oldAgent = checkAgentCompatibility('v1', '0.0.9');
		expect(oldAgent.compatible).toBe(false);
		expect(oldAgent.reason).toContain('below minimum');

		const malformed = checkAgentCompatibility('v1', 'not-a-version');
		expect(malformed.compatible).toBe(false);
	});
});
