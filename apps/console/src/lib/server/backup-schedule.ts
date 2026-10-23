// Five-field numeric cron evaluated in the configured IANA timezone against UTC minutes.
// DST gaps have no run; repeated wall-clock times have two distinct, deduplicated UTC windows.
const ranges = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 6],
] as const;
export function parseBackupCron(expression: string) {
	const fields = expression.trim().split(/\s+/);
	if (fields.length !== 5) throw Error('Use five cron fields');
	return fields.map((field, i) => {
		const [min, max] = ranges[i]!,
			values = new Set<number>();
		for (const item of field.split(',')) {
			const [span, stepText, ...extra] = item.split('/');
			const step = stepText === undefined ? 1 : Number(stepText);
			if (
				extra.length ||
				(stepText !== undefined && !/^\d+$/.test(stepText)) ||
				!span ||
				!Number.isInteger(step) ||
				step < 1 ||
				step > max - min + 1
			)
				throw Error('Invalid cron step');
			const [fromText, toText, ...rest] = span.split('-');
			if (rest.length || !fromText || (span !== '*' && !/^\d+(?:-\d+)?$/.test(span)))
				throw Error('Invalid cron range');
			const from = span === '*' ? min : Number(fromText),
				to = span === '*' ? max : toText === undefined ? from : Number(toText);
			if (
				!Number.isInteger(from) ||
				!Number.isInteger(to) ||
				from < min ||
				to > max ||
				from > to
			)
				throw Error('Cron value out of range');
			for (let n = from; n <= to; n += step) values.add(n);
		}
		return { values, wildcard: field === '*' };
	});
}
export function nextBackupRun(expression: string, timezone: string, after: Date) {
	const cron = parseBackupCron(expression);
	if (!Number.isFinite(after.getTime())) throw Error('Invalid scheduling date');
	// With an unrestricted weekday, an impossible calendar date can never match.
	if (
		cron[4]!.wildcard &&
		![...cron[3]!.values].some((month) =>
			[...cron[2]!.values].some(
				(day) => new Date(Date.UTC(2000, month - 1, day)).getUTCMonth() === month - 1,
			),
		)
	)
		throw Error('No realizable backup date');
	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone: timezone,
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		weekday: 'short',
		hourCycle: 'h23',
	});
	const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	let time = Math.floor(after.getTime() / 60000) * 60000 + 60000;
	// Bound the search and explicitly reject expressions with no realizable window.
	const deadline = time + 366 * 5 * 86400000;
	for (; time < deadline; time += 60000) {
		const parts = Object.fromEntries(
			formatter.formatToParts(time).map((p) => [p.type, p.value]),
		);
		if (!cron[3]!.values.has(Number(parts.month))) {
			continue;
		}
		const day = cron[2]!.values.has(Number(parts.day)),
			weekday = cron[4]!.values.has(weekdays.indexOf(parts.weekday!));
		const calendar = cron[2]!.wildcard ? weekday : cron[4]!.wildcard ? day : day || weekday;
		if (
			calendar &&
			cron[1]!.values.has(Number(parts.hour)) &&
			cron[0]!.values.has(Number(parts.minute))
		)
			return new Date(time);
	}
	throw Error('No backup window found within five years');
}
