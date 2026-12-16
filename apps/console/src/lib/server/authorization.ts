import '@tanstack/react-start/server-only';
import { getRequestHeaders } from '@tanstack/react-start/server';
import { eq } from 'drizzle-orm';
import { isAdministrator } from '../runtime';
import { auth } from './auth';
import { database, initializeDatabase } from './db';
import { user as userTable } from './db/schema';
import { ControlError } from './errors';

export { requirePermission } from './rbac';

export async function requireSession() {
	await initializeDatabase();
	const session = await auth().api.getSession({ headers: getRequestHeaders() });
	if (!session) throw new ControlError('unauthorized');
	const [row] = await database()
		.db.select({
			id: userTable.id,
			name: userTable.name,
			email: userTable.email,
			role: userTable.role,
			disabled: userTable.disabled,
		})
		.from(userTable)
		.where(eq(userTable.id, session.user.id))
		.limit(1);
	if (!row || row.disabled) throw new ControlError('forbidden');
	(await import('./operations')).ensureWorker();
	return {
		id: row.id,
		name: row.name,
		email: row.email,
		role: row.role,
		isAdmin: isAdministrator({ user: { role: row.role } }),
	};
}

export async function requireAdmin() {
	const actor = await requireSession();
	if (!actor.isAdmin) throw new ControlError('forbidden');
	return actor;
}
