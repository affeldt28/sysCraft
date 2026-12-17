import { describe, expect, it } from 'vitest';
import {
	formatBytes,
	formatDateTime,
	formatDuration,
	formatNumber,
	formatRelativeTime,
} from './format';

describe('format helpers', () => {
	it('formats byte sizes cleanly with fallbacks and explicit units', () => {
		expect(formatBytes(null)).toBe('Unavailable');
		expect(formatBytes(undefined, { fallback: '-' })).toBe('-');
		expect(formatBytes(512)).toBe('512 B');
		expect(formatBytes(1536)).toBe('1.5 KiB');
		expect(formatBytes(10 * 1024 * 1024, { unit: 'MiB' })).toBe('10.0 MiB');
		expect(formatBytes(2 * 1024 * 1024 * 1024, { unit: 'GiB' })).toBe('2.0 GiB');
	});

	it('formats timestamps, relative times, durations, and numbers safely', () => {
		expect(formatDateTime(null)).toBe('Never');
		expect(formatDateTime('not-a-date')).toBe('Never');
		const now = new Date('2026-12-17T10:00:00.000Z').getTime();
		expect(formatRelativeTime('2026-12-17T09:59:40.000Z', now)).toBe('Just now');
		expect(formatRelativeTime('2026-12-17T09:55:00.000Z', now)).toBe('5m ago');
		expect(formatRelativeTime('2026-12-17T07:00:00.000Z', now)).toBe('3h ago');
		expect(formatDuration(450)).toBe('450 ms');
		expect(formatDuration(2500)).toBe('2.5 s');
		expect(formatDuration(135_000)).toBe('2m 15s');
		expect(formatNumber(null)).toBe('Unavailable');
		expect(formatNumber(12345)).toContain('12');
	});
});
