import '@tanstack/react-start/server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { decryptDatabaseCredential, encryptDatabaseCredential } from './database-credentials';
import type { database } from './db';
import {
	databaseAssociations,
	databaseCredentials,
	databaseGrants,
	databaseInstances,
	databaseUsers,
	managedDatabases,
	operations,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { unseal } from './operation-security';
import { componentId } from './operations';

type Transaction = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];
export async function managedWebsiteDatabase(
	tx: Transaction,
	site: typeof websites.$inferSelect,
	create = false,
	preferredInstanceId?: string,
) {
	let [association] = await tx
		.select()
		.from(databaseAssociations)
		.where(eq(databaseAssociations.websiteId, site.id));
	if (!association && !create) return null; // Existing installations remain on their original server and password.
	let instanceId = association?.instanceId;
	if (!instanceId && preferredInstanceId) {
		const [selected] = await tx
			.select()
			.from(databaseInstances)
			.where(
				and(
					eq(databaseInstances.id, preferredInstanceId),
					isNull(databaseInstances.deletedAt),
				),
			)
			.limit(1);
		if (
			!selected ||
			selected.serverId !== site.serverId ||
			selected.engine !== 'mariadb' ||
			selected.purpose !== 'hosting'
		) {
			throw new ControlError('validation_error');
		}
		if (selected.observedState !== 'ready') {
			throw new ControlError('conflict');
		}
		instanceId = selected.id;
	}
	if (!instanceId) {
		const [available] = await tx
			.select()
			.from(databaseInstances)
			.where(
				and(
					eq(databaseInstances.serverId, site.serverId),
					eq(databaseInstances.engine, 'mariadb'),
					eq(databaseInstances.purpose, 'hosting'),
					eq(databaseInstances.observedState, 'ready'),
					isNull(databaseInstances.deletedAt),
				),
			)
			.limit(1);
		if (!available) throw new ControlError('database_instance_required');
		instanceId = available.id;
	}
	const [instance] = await tx
		.select()
		.from(databaseInstances)
		.where(
			and(
				eq(databaseInstances.id, instanceId),
				eq(databaseInstances.serverId, site.serverId),
				eq(databaseInstances.purpose, 'hosting'),
				isNull(databaseInstances.deletedAt),
			),
		);
	if (!instance || instance.engine !== 'mariadb') throw new ControlError('forbidden');
	if (create) {
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, instance.id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
				),
			);
		if (busy) throw new ControlError('conflict');
	}
	const databaseId = componentId(site.id, 'database'),
		userId = componentId(site.id, 'database-user');
	if (!association) {
		const id = site.id.replaceAll('-', ''),
			credentialId = crypto.randomUUID();
		const password = (unseal(site.encryptedSecrets) as { database_password: string })
			.database_password;
		await tx.insert(databaseCredentials).values({
			id: credentialId,
			subjectId: userId,
			purpose: 'application_user',
			envelope: encryptDatabaseCredential(userId, 'application_user', password),
		});
		await tx.insert(databaseUsers).values({
			id: userId,
			instanceId,
			engine: 'mariadb',
			username: `fw_${id.slice(0, 24)}`,
			accountHost: '%',
			acknowledgeWildcard: true,
			credentialId,
		});
		await tx.insert(managedDatabases).values({
			id: databaseId,
			instanceId,
			engine: 'mariadb',
			name: `syscraft_wp_${id}`,
			encoding: 'utf8mb4',
			collation: 'utf8mb4_unicode_ci',
			observedState: 'provisioning',
		});
		[association] = await tx
			.insert(databaseAssociations)
			.values({
				id: crypto.randomUUID(),
				databaseId,
				instanceId,
				serverId: site.serverId,
				engine: 'mariadb',
				websiteId: site.id,
			})
			.returning();
	}
	const [admin] = await tx
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, instance.adminCredentialId));
	const [monitor] = await tx
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, instance.monitorCredentialId));
	if (!admin || !monitor) throw new ControlError('internal_error');
	return {
		instance_id: instance.id,
		database_id: databaseId,
		user_id: userId,
		instance: {
			command: 'inspect',
			configuration: {
				engine: instance.engine,
				version: instance.version,
				cpu_cores: instance.cpuCores,
				memory_mib: instance.memoryMib,
				max_connections: instance.maxConnections,
			},
			admin_password: decryptDatabaseCredential(
				admin.envelope,
				instance.id,
				'instance_admin',
			),
			monitor_password: decryptDatabaseCredential(
				monitor.envelope,
				instance.id,
				'instance_monitor',
			),
			bootstrap_password: null,
			acknowledge_dependencies: false,
		},
	};
}
export async function finishWebsiteDatabase(tx: Transaction, siteId: string, succeeded: boolean) {
	const [association] = await tx
		.select()
		.from(databaseAssociations)
		.where(eq(databaseAssociations.websiteId, siteId));
	if (!association) return;
	await tx
		.update(managedDatabases)
		.set({ observedState: succeeded ? 'ready' : 'failed', updatedAt: new Date() })
		.where(eq(managedDatabases.id, association.databaseId));
	await tx
		.update(databaseUsers)
		.set({ status: succeeded ? 'active' : 'failed', updatedAt: new Date() })
		.where(eq(databaseUsers.id, componentId(siteId, 'database-user')));
	if (succeeded) {
		const { databasePermissionPreset } = await import('@syscraft/api-contract');
		const policy = databasePermissionPreset('mariadb', 'application_owner');
		await tx
			.insert(databaseGrants)
			.values({
				databaseId: association.databaseId,
				userId: componentId(siteId, 'database-user'),
				instanceId: association.instanceId,
				engine: 'mariadb',
				policy,
			})
			.onConflictDoNothing();
	}
}
