import { createServerFn } from '@tanstack/react-start';
export const getAccess = createServerFn({ method: 'GET' }).handler(async () => {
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
	const summary = session
		? await (await import('./server/rbac')).getUserAccessSummary(session.user.id)
		: null;
	return {
		needsSetup,
		user: summary,
		release: summary?.isAdmin
			? (await import('../../../../ops/containers/releases')).availableRelease()
			: null,
	};
});
