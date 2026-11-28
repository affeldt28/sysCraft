export function isAdministrator(session: { user: { role?: string } } | null | undefined) {
	return session?.user.role === 'admin';
}
