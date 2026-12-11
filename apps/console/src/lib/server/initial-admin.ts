import { hashPassword } from 'better-auth/crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { database, initializeDatabase } from './db';
import { account, auditEvents, user } from './db/schema';
import { ControlError } from './errors';
export const initialAdminSchema = z
	.object({
		email: z.email().max(254),
		name: z.string().trim().min(1).max(100),
		password: z.string().min(12).max(128),
	})
	.strict();
export async function createInitialAdmin(input: unknown) {
	const data = initialAdminSchema.parse(input);
	await initializeDatabase();
	const password = await hashPassword(data.password);
	const id = crypto.randomUUID();
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711821)`);
		if ((await tx.select({ id: user.id }).from(user).limit(1)).length)
			throw new ControlError('forbidden');
		await tx
			.insert(user)
			.values({ id, name: data.name, email: data.email, emailVerified: true, role: 'admin' });
		await tx.insert(account).values({
			id: crypto.randomUUID(),
			accountId: id,
			providerId: 'credential',
			userId: id,
			password,
		});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor: id,
			action: 'admin.setup',
			resourceType: 'user',
			resourceId: id,
			result: 'Success',
		});
	});
	try {
		const { ensureDefaultMariaDbInstance } = await import('./databases');
		await ensureDefaultMariaDbInstance(id);
	} catch (error) {
		process.stderr.write(
			`${JSON.stringify({
				level: 'warn',
				component: 'initial_admin',
				message: 'default MariaDB bootstrap skipped',
				detail: error instanceof Error ? error.message : String(error),
			})}\n`,
		);
	}
	return { id };
}
