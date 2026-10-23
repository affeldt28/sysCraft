import { expect, it } from 'vitest';
import { nextBackupRun, parseBackupCron } from './backup-schedule';

it('handles hourly, monthly and numeric cron rules', () => {
	expect(nextBackupRun('0 * * * *', 'UTC', new Date('2026-01-01T00:05Z')).toISOString()).toBe(
		'2026-01-01T01:00:00.000Z',
	);
	expect(nextBackupRun('0 2 1 * *', 'UTC', new Date('2026-01-31T23:00Z')).toISOString()).toBe(
		'2026-02-01T02:00:00.000Z',
	);
	expect(() => parseBackupCron('0 25 * * *')).toThrow();
	expect(() => parseBackupCron('* * * * * ; command')).toThrow();
});
it('skips missing DST minutes and preserves both repeated UTC windows', () => {
	expect(
		nextBackupRun('30 2 * * *', 'Europe/Berlin', new Date('2026-03-28T02:00Z')).toISOString(),
	).toBe('2026-03-30T00:30:00.000Z');
	const first = nextBackupRun('30 2 * * *', 'Europe/Berlin', new Date('2026-10-24T02:00Z'));
	expect(first.toISOString()).toBe('2026-10-25T00:30:00.000Z');
	expect(nextBackupRun('30 2 * * *', 'Europe/Berlin', first).toISOString()).toBe(
		'2026-10-25T01:30:00.000Z',
	);
});

it('rejects impossible dates and malformed steps without a long search', () => {
	expect(() => nextBackupRun('0 0 31 2 *', 'UTC', new Date())).toThrow('No realizable');
	expect(() => nextBackupRun('0 * * * *', 'UTC', new Date('invalid'))).toThrow(
		'Invalid scheduling date',
	);
	expect(() => parseBackupCron('*/1e0 * * * *')).toThrow();
});
