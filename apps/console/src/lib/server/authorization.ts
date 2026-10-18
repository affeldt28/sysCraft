import '@tanstack/react-start/server-only';
import { getRequestHeaders } from '@tanstack/react-start/server';
import { isAdministrator } from '../runtime';
import { auth } from './auth';
import { ControlError } from './errors';
export async function requireAdmin() {
	const { initializeDatabase } = await import('./db');
	await initializeDatabase();
	const session = await auth().api.getSession({ headers: getRequestHeaders() });
	if (!session) throw new ControlError('unauthorized');
	if (!isAdministrator(session)) throw new ControlError('forbidden');
	(await import('./operations')).ensureWorker();
	return session.user;
}
