import { createServerFn } from '@tanstack/react-start';
export const getAccess = createServerFn({ method: 'GET' }).handler(async () => {
	const { dataMode, isAdministrator } = await import('./runtime');
	const mode = dataMode(process.env);
	if (mode === 'demo') return { mode, user: null };
	const { auth } = await import('./server/auth');
	const { getRequestHeaders } = await import('@tanstack/react-start/server');
	const session = await auth().api.getSession({ headers: getRequestHeaders() });
	return {
		mode,
		user:
			isAdministrator(session) && session
				? { id: session.user.id, name: session.user.name, email: session.user.email }
				: null,
	};
});
