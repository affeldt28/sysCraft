import '@tanstack/react-start/server-only';
import {
	databaseInstancePublicSchema,
	databasePublicSchema,
	databaseUserPublicSchema,
} from '@syscraft/api-contract';
import type { databaseInstances, databaseUsers, managedDatabases } from './db/schema';
export function publicDatabaseInstance(row: typeof databaseInstances.$inferSelect) {
	return databaseInstancePublicSchema.parse({
		id: row.id,
		serverId: row.serverId,
		name: row.name,
		engine: row.engine,
		version: row.version,
		purpose: row.purpose,
		desiredState: row.desiredState,
		observedState: row.observedState,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	});
}
export function publicDatabase(row: typeof managedDatabases.$inferSelect) {
	return databasePublicSchema.parse({
		id: row.id,
		instanceId: row.instanceId,
		engine: row.engine,
		name: row.name,
		ownerId: row.ownerId,
		encoding: row.encoding,
		collation: row.collation,
		desiredState: row.desiredState,
		observedState: row.observedState,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	});
}
export function publicDatabaseUser(row: typeof databaseUsers.$inferSelect) {
	return databaseUserPublicSchema.parse({
		id: row.id,
		instanceId: row.instanceId,
		engine: row.engine,
		username: row.username,
		accountHost: row.accountHost,
		status: row.status,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	});
}
