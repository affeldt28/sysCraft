export type DataMode = 'demo' | 'live';
export function dataMode(env: Record<string, string | undefined>): DataMode {
	const mode = env.SYSCRAFT_MODE ?? (env.NODE_ENV === 'production' ? 'live' : 'demo');
	if (mode !== 'demo' && mode !== 'live') throw new Error('SYSCRAFT_MODE must be demo or live');
	return mode;
}
export function isAdministrator(session: { user: { role?: string } } | null | undefined) {
	return session?.user.role === 'admin';
}
