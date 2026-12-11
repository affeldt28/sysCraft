const LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER_CHARS = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const SYMBOL_CHARS = '!@#$%^&*()-_=+';
const ALL_PASSWORD_CHARS = `${UPPER_CHARS}${LOWER_CHARS}${DIGIT_CHARS}${SYMBOL_CHARS}`;

function randomIndex(max: number): number {
	const limit = Math.floor(0x100000000 / max) * max;
	const buf = new Uint32Array(1);
	let value = 0;
	do {
		crypto.getRandomValues(buf);
		value = buf[0] ?? 0;
	} while (value >= limit);
	return value % max;
}

export function randomLowerAlnum(length: number): string {
	let out = '';
	for (let i = 0; i < length; i += 1) {
		out += LOWER_ALNUM[randomIndex(LOWER_ALNUM.length)]!;
	}
	return out;
}

export function generateDefaultHostname(defaultDomain: string, length = 6): string {
	const normalized = defaultDomain
		.trim()
		.toLowerCase()
		.replace(/^\.+|\.+$/g, '');
	if (!normalized) return '';
	return `${randomLowerAlnum(length)}.${normalized}`;
}

export function generateWordPressUsername(): string {
	return `adm_${randomLowerAlnum(5)}`;
}

export function generateWordPressSiteIdentity(): { name: string; title: string } {
	const suffix = randomLowerAlnum(5);
	return {
		name: `wordpress-${suffix}`,
		title: `WordPress ${suffix.toUpperCase()}`,
	};
}

export function generateNginxSiteIdentity(): { name: string; title: string } {
	const suffix = randomLowerAlnum(5);
	return {
		name: `nginx-${suffix}`,
		title: `Nginx ${suffix.toUpperCase()}`,
	};
}

export function generateWordPressPassword(length = 24): string {
	const targetLength = Math.max(16, Math.min(128, length));
	const chars = [
		UPPER_CHARS[randomIndex(UPPER_CHARS.length)]!,
		LOWER_CHARS[randomIndex(LOWER_CHARS.length)]!,
		DIGIT_CHARS[randomIndex(DIGIT_CHARS.length)]!,
		SYMBOL_CHARS[randomIndex(SYMBOL_CHARS.length)]!,
	];
	while (chars.length < targetLength) {
		chars.push(ALL_PASSWORD_CHARS[randomIndex(ALL_PASSWORD_CHARS.length)]!);
	}
	for (let i = chars.length - 1; i > 0; i -= 1) {
		const j = randomIndex(i + 1);
		const tmp = chars[i]!;
		chars[i] = chars[j]!;
		chars[j] = tmp;
	}
	return chars.join('');
}
