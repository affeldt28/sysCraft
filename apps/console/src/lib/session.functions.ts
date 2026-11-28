import { createServerFn } from '@tanstack/react-start';
export const getAccess = createServerFn({ method: 'GET' }).handler(async () => {
	const { dataMode, isAdministrator } = await import('./runtime');
	const mode = dataMode(process.env);
	if (mode === 'demo') return { mode, user: null, needsSetup: false, release: null };
	const { database, initializeDatabase, managedDevelopment } = await import('./server/db');
	await initializeDatabase();
	(await import('./server/operations')).ensureWorker();
	const { user } = await import('./server/db/schema');
	const needsSetup =
		managedDevelopment() &&
		(await database().db.select({ id: user.id }).from(user).limit(1)).length === 0;
	const { auth } = await import('./server/auth');
	const { getRequestHeaders } = await import('@tanstack/react-start/server');
	const session = await auth().api.getSession({ headers: getRequestHeaders() });
	const administrator = isAdministrator(session) && session;
	return {
		mode,
		needsSetup,
		user: administrator
			? { id: administrator.user.id, name: administrator.user.name, email: administrator.user.email }
			: null,
		release: administrator
			? (await import('../../../../ops/containers/releases')).availableRelease()
			: null,
	};
});
