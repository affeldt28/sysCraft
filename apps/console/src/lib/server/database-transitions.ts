import '@tanstack/react-start/server-only';
import { databasePermissionsSchema } from '@syscraft/api-contract';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { database } from './db';
import {
	databaseAssociations,
	databaseCredentials,
	databaseGrants,
	databaseUsers,
	managedDatabases,
	websites,
} from './db/schema';
import { unseal } from './operation-security';

type Transaction = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];
const transitionSchema = z.discriminatedUnion('kind', [
	z
		.object({ kind: z.literal('detach_website'), databaseId: z.uuid(), websiteId: z.uuid() })
		.strict(),
	z
		.object({
			kind: z.literal('associate'),
			databaseId: z.uuid(),
			containerId: z.uuid(),
			detach: z.boolean(),
			serverId: z.uuid(),
			engine: z.enum(['mariadb', 'postgres']),
		})
		.strict(),
	z
		.object({
			kind: z.enum(['create_user', 'delete_user', 'create_database', 'delete_database']),
			id: z.uuid(),
		})
		.strict(),
	z
		.object({
			kind: z.literal('rotate_password'),
			id: z.uuid(),
			credentialId: z.uuid(),
			envelope: z.string().max(10000),
			websiteId: z.uuid().optional(),
			websiteSecrets: z.string().max(30000).optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal('permissions'),
			databaseId: z.uuid(),
			userId: z.uuid(),
			policy: databasePermissionsSchema,
		})
		.strict(),
]);
export async function applyDatabaseTransition(
	tx: Transaction,
	payload: string,
	succeeded: boolean,
	instanceId: string,
) {
	const body = unseal(payload) as { controlTransition: unknown };
	const transition = transitionSchema.parse(body.controlTransition);
	if (succeeded && transition.kind === 'detach_website')
		await tx
			.delete(databaseAssociations)
			.where(
				and(
					eq(databaseAssociations.databaseId, transition.databaseId),
					eq(databaseAssociations.websiteId, transition.websiteId),
				),
			);
	if (succeeded && transition.kind === 'associate') {
		if (transition.detach)
			await tx
				.delete(databaseAssociations)
				.where(
					and(
						eq(databaseAssociations.databaseId, transition.databaseId),
						eq(databaseAssociations.containerResourceId, transition.containerId),
					),
				);
		else
			await tx
				.insert(databaseAssociations)
				.values({
					id: crypto.randomUUID(),
					databaseId: transition.databaseId,
					containerResourceId: transition.containerId,
					instanceId,
					serverId: transition.serverId,
					engine: transition.engine,
				})
				.onConflictDoNothing();
	}
	if (transition.kind === 'create_user' || transition.kind === 'delete_user') {
		await tx
			.update(databaseUsers)
			.set({
				status: succeeded
					? transition.kind === 'create_user'
						? 'active'
						: 'deleted'
					: 'failed',
				updatedAt: new Date(),
				...(succeeded && transition.kind === 'delete_user'
					? { deletedAt: new Date() }
					: {}),
			})
			.where(
				and(eq(databaseUsers.id, transition.id), eq(databaseUsers.instanceId, instanceId)),
			);
	} else if (transition.kind === 'create_database' || transition.kind === 'delete_database') {
		await tx
			.update(managedDatabases)
			.set({
				observedState: succeeded
					? transition.kind === 'create_database'
						? 'ready'
						: 'deleted'
					: 'failed',
				updatedAt: new Date(),
				...(succeeded && transition.kind === 'delete_database'
					? { deletedAt: new Date(), desiredState: 'deleted' }
					: {}),
			})
			.where(
				and(
					eq(managedDatabases.id, transition.id),
					eq(managedDatabases.instanceId, instanceId),
				),
			);

		if (succeeded && transition.kind === 'create_database') {
			const [db] = await tx
				.select()
				.from(managedDatabases)
				.where(eq(managedDatabases.id, transition.id));
			if (db?.ownerId) {
				const { databasePermissionPreset } = await import('@syscraft/api-contract');
				await tx
					.insert(databaseGrants)
					.values({
						databaseId: db.id,
						userId: db.ownerId,
						instanceId,
						engine: db.engine,
						policy: databasePermissionPreset(db.engine, 'application_owner'),
					})
					.onConflictDoNothing();
			}
		}
		if (succeeded && transition.kind === 'delete_database')
			await tx.delete(databaseGrants).where(eq(databaseGrants.databaseId, transition.id));
	} else if (succeeded && transition.kind === 'rotate_password') {
		const updated = await tx
			.update(databaseCredentials)
			.set({ envelope: transition.envelope, updatedAt: new Date() })
			.where(
				and(
					eq(databaseCredentials.id, transition.credentialId),
					eq(databaseCredentials.subjectId, transition.id),
					eq(databaseCredentials.purpose, 'application_user'),
				),
			)
			.returning();
		if (updated.length !== 1) throw Error('Credential scope changed during rotation');
		if (transition.websiteId && transition.websiteSecrets)
			await tx
				.update(websites)
				.set({ encryptedSecrets: transition.websiteSecrets, updatedAt: new Date() })
				.where(eq(websites.id, transition.websiteId));
	} else if (succeeded && transition.kind === 'permissions') {
		const { policy } = transition;
		const revoked =
			policy.engine === 'mariadb'
				? policy.privileges.length === 0
				: !policy.database_owner &&
					policy.database_privileges.length === 0 &&
					policy.schema_privileges.length === 0 &&
					policy.table_privileges.length === 0 &&
					policy.sequence_privileges.length === 0 &&
					!policy.routine_execute;
		if (revoked)
			await tx
				.delete(databaseGrants)
				.where(
					and(
						eq(databaseGrants.databaseId, transition.databaseId),
						eq(databaseGrants.userId, transition.userId),
					),
				);
		else
			await tx
				.insert(databaseGrants)
				.values({
					databaseId: transition.databaseId,
					userId: transition.userId,
					instanceId,
					engine: policy.engine,
					policy,
				})
				.onConflictDoUpdate({
					target: [databaseGrants.databaseId, databaseGrants.userId],
					set: { policy, updatedAt: new Date() },
				});
	}
}

// Called only while the queue row is still Pending and unleased: no agent mutation has started.
export async function cancelDatabaseReservation(
	tx: Transaction,
	payload: string,
	instanceId: string,
) {
	const { controlTransition } = unseal(payload) as { controlTransition: unknown };
	const transition = transitionSchema.parse(controlTransition);
	if (transition.kind === 'create_user')
		await tx
			.update(databaseUsers)
			.set({ status: 'deleted', deletedAt: new Date(), updatedAt: new Date() })
			.where(
				and(eq(databaseUsers.id, transition.id), eq(databaseUsers.instanceId, instanceId)),
			);
	if (transition.kind === 'create_database')
		await tx
			.update(managedDatabases)
			.set({
				desiredState: 'deleted',
				observedState: 'deleted',
				deletedAt: new Date(),
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(managedDatabases.id, transition.id),
					eq(managedDatabases.instanceId, instanceId),
				),
			);
}
