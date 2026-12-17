import '@tanstack/react-start/server-only';
import {
	type EnvironmentApply,
	type EnvironmentUpsert,
	type EnvironmentVariableUpsert,
	environmentApplySchema,
	environmentUpsertSchema,
	environmentVariableUpsertSchema,
	type PublicEnvironment,
	type PublicEnvironmentVariable,
	type WebsiteRuntime,
} from '@syscraft/api-contract';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { database } from './db';
import {
	auditEvents,
	hostingInfrastructure,
	operations,
	websiteDeployments,
	websiteDomains,
	websiteEnvironments,
	websiteEnvironmentVariables,
	websites,
} from './db/schema';
import { decryptEnvironmentSecret, encryptEnvironmentSecret } from './environment-secrets';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
import { website, websiteBody } from './websites';

export async function resolveWebsiteIdFromEnvironment(environmentId: string): Promise<string> {
	const [env] = await database()
		.db.select({ websiteId: websiteEnvironments.websiteId })
		.from(websiteEnvironments)
		.where(eq(websiteEnvironments.id, environmentId))
		.limit(1);
	if (!env) throw new ControlError('not_found');
	return env.websiteId;
}

export async function resolveWebsiteIdFromVariable(variableId: string): Promise<string> {
	const [row] = await database()
		.db.select({ websiteId: websiteEnvironments.websiteId })
		.from(websiteEnvironmentVariables)
		.innerJoin(
			websiteEnvironments,
			eq(websiteEnvironments.id, websiteEnvironmentVariables.environmentId),
		)
		.where(eq(websiteEnvironmentVariables.id, variableId))
		.limit(1);
	if (!row) throw new ControlError('not_found');
	return row.websiteId;
}

function publicVariable(
	row: typeof websiteEnvironmentVariables.$inferSelect,
): PublicEnvironmentVariable {
	return {
		id: row.id,
		environmentId: row.environmentId,
		key: row.key,
		isSecret: row.isSecret,
		value: row.isSecret ? null : (row.plainValue ?? ''),
		hasValue: Boolean(row.isSecret ? row.encryptedEnvelope : row.plainValue !== null),
		fingerprint: row.fingerprint ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

function publicEnvironment(
	row: typeof websiteEnvironments.$inferSelect,
	vars: Array<typeof websiteEnvironmentVariables.$inferSelect>,
): PublicEnvironment {
	return {
		id: row.id,
		websiteId: row.websiteId,
		name: row.name as PublicEnvironment['name'],
		label: row.label,
		domains: row.domains,
		cpuCores: row.cpuCores ?? null,
		memoryMib: row.memoryMib ?? null,
		accessMode: row.accessMode as PublicEnvironment['accessMode'],
		allowedCidrs: row.allowedCidrs,
		autoDeployBranch: row.autoDeployBranch ?? null,
		pendingRestart: row.pendingRestart,
		lastAppliedAt: row.lastAppliedAt?.toISOString() ?? null,
		variables: vars.map(publicVariable),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listWebsiteEnvironments(websiteId: string): Promise<PublicEnvironment[]> {
	await website(websiteId);
	const db = database().db;
	const envs = await db
		.select()
		.from(websiteEnvironments)
		.where(eq(websiteEnvironments.websiteId, websiteId))
		.orderBy(asc(websiteEnvironments.createdAt));
	if (envs.length === 0) return [];
	const vars = await db
		.select()
		.from(websiteEnvironmentVariables)
		.where(
			inArray(
				websiteEnvironmentVariables.environmentId,
				envs.map((e) => e.id),
			),
		)
		.orderBy(asc(websiteEnvironmentVariables.key));
	return envs.map((env) =>
		publicEnvironment(
			env,
			vars.filter((v) => v.environmentId === env.id),
		),
	);
}

export async function upsertWebsiteEnvironment(
	raw: EnvironmentUpsert,
	actor: string,
): Promise<PublicEnvironment> {
	const input = environmentUpsertSchema.parse(raw);
	const site = await website(input.websiteId);
	if (site.deletedAt || site.desiredState === 'deleted') {
		throw new ControlError('validation_error');
	}

	const saved = await database().db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(websiteEnvironments)
			.where(
				and(
					eq(websiteEnvironments.websiteId, site.id),
					eq(websiteEnvironments.name, input.name),
				),
			);
		const now = new Date();
		const id = existing?.id ?? crypto.randomUUID();
		const label = input.label ?? existing?.label ?? input.name;
		const [row] = await tx
			.insert(websiteEnvironments)
			.values({
				id,
				websiteId: site.id,
				name: input.name,
				label,
				domains: input.domains,
				cpuCores: input.cpuCores ?? null,
				memoryMib: input.memoryMib ?? null,
				accessMode: input.accessMode,
				allowedCidrs: input.allowedCidrs,
				autoDeployBranch: input.autoDeployBranch ?? null,
				pendingRestart: true,
				updatedBy: actor,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: [websiteEnvironments.websiteId, websiteEnvironments.name],
				set: {
					label,
					domains: input.domains,
					cpuCores: input.cpuCores ?? null,
					memoryMib: input.memoryMib ?? null,
					accessMode: input.accessMode,
					allowedCidrs: input.allowedCidrs,
					autoDeployBranch: input.autoDeployBranch ?? null,
					pendingRestart: true,
					updatedBy: actor,
					updatedAt: now,
				},
			})
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'website.environment.upsert',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Succeeded',
			metadata: {
				environmentId: id,
				name: input.name,
				accessMode: input.accessMode,
			},
		});

		const vars = await tx
			.select()
			.from(websiteEnvironmentVariables)
			.where(eq(websiteEnvironmentVariables.environmentId, id))
			.orderBy(asc(websiteEnvironmentVariables.key));
		return publicEnvironment(row!, vars);
	});
	return saved;
}

export async function upsertEnvironmentVariable(
	raw: EnvironmentVariableUpsert,
	actor: string,
): Promise<PublicEnvironmentVariable> {
	const input = environmentVariableUpsertSchema.parse(raw);
	const sealed = input.isSecret ? encryptEnvironmentSecret(input.value) : null;

	return database().db.transaction(async (tx) => {
		const [env] = await tx
			.select()
			.from(websiteEnvironments)
			.where(eq(websiteEnvironments.id, input.environmentId));
		if (!env) throw new ControlError('not_found');

		const [existing] = await tx
			.select()
			.from(websiteEnvironmentVariables)
			.where(
				and(
					eq(websiteEnvironmentVariables.environmentId, env.id),
					eq(websiteEnvironmentVariables.key, input.key),
				),
			);
		const now = new Date();
		const [row] = await tx
			.insert(websiteEnvironmentVariables)
			.values({
				id: existing?.id ?? crypto.randomUUID(),
				environmentId: env.id,
				key: input.key,
				isSecret: input.isSecret,
				plainValue: input.isSecret ? null : input.value,
				encryptedEnvelope: sealed?.envelope ?? null,
				fingerprint: sealed?.fingerprint ?? null,
				updatedBy: actor,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: [
					websiteEnvironmentVariables.environmentId,
					websiteEnvironmentVariables.key,
				],
				set: {
					isSecret: input.isSecret,
					plainValue: input.isSecret ? null : input.value,
					encryptedEnvelope: sealed?.envelope ?? null,
					fingerprint: sealed?.fingerprint ?? null,
					updatedBy: actor,
					updatedAt: now,
				},
			})
			.returning();

		await tx
			.update(websiteEnvironments)
			.set({ pendingRestart: true, updatedAt: now, updatedBy: actor })
			.where(eq(websiteEnvironments.id, env.id));

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'website.environment.var.upsert',
			resourceType: 'website',
			resourceId: env.websiteId,
			result: 'Succeeded',
			metadata: {
				environmentId: env.id,
				key: input.key,
				isSecret: input.isSecret,
			},
		});

		return publicVariable(row!);
	});
}

export async function deleteEnvironmentVariable(
	variableId: string,
	actor: string,
): Promise<{ deleted: true }> {
	await database().db.transaction(async (tx) => {
		const [removed] = await tx
			.delete(websiteEnvironmentVariables)
			.where(eq(websiteEnvironmentVariables.id, variableId))
			.returning();
		if (!removed) throw new ControlError('not_found');
		const [env] = await tx
			.select()
			.from(websiteEnvironments)
			.where(eq(websiteEnvironments.id, removed.environmentId));
		if (env) {
			await tx
				.update(websiteEnvironments)
				.set({ pendingRestart: true, updatedAt: new Date(), updatedBy: actor })
				.where(eq(websiteEnvironments.id, env.id));
			await tx.insert(auditEvents).values({
				id: crypto.randomUUID(),
				actor,
				action: 'website.environment.var.delete',
				resourceType: 'website',
				resourceId: env.websiteId,
				result: 'Succeeded',
				metadata: { environmentId: env.id, key: removed.key },
			});
		}
	});
	return { deleted: true };
}

export async function applyWebsiteEnvironment(raw: EnvironmentApply, actor: string) {
	const input = environmentApplySchema.parse(raw);
	const db = database().db;
	const [envRow] = await db
		.select()
		.from(websiteEnvironments)
		.where(eq(websiteEnvironments.id, input.environmentId));
	if (!envRow) throw new ControlError('not_found');

	const site = await website(envRow.websiteId);
	if (site.deletedAt || site.desiredState === 'deleted') {
		throw new ControlError('validation_error');
	}
	const host = await server(site.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const varRows = await db
		.select()
		.from(websiteEnvironmentVariables)
		.where(eq(websiteEnvironmentVariables.environmentId, envRow.id))
		.orderBy(asc(websiteEnvironmentVariables.key));
	const resolvedEnvVars: Record<string, string> = {};
	for (const row of varRows) {
		resolvedEnvVars[row.key] = row.isSecret
			? decryptEnvironmentSecret(row.encryptedEnvelope!)
			: (row.plainValue ?? '');
	}

	const nextRuntime: WebsiteRuntime = {
		...site.runtime,
		cpu_cores: envRow.cpuCores ?? site.runtime.cpu_cores,
		memory_mib: envRow.memoryMib ?? site.runtime.memory_mib,
		...(site.runtime.git && envRow.autoDeployBranch
			? { git: { ...site.runtime.git, branch: envRow.autoDeployBranch } }
			: {}),
	};
	const hash = fingerprint({
		environmentId: envRow.id,
		runtime: nextRuntime,
		keys: Object.keys(resolvedEnvVars),
	});

	const applied = await db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			return { op: duplicate, env: publicEnvironment(envRow, varRows) };
		}

		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, site.id),
					inArray(operations.status, ['Pending', 'Running', 'Waiting']),
				),
			);
		if (busy) throw new ControlError('conflict');

		const domainRows = await tx
			.select({ hostname: websiteDomains.hostname })
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, site.id));
		const hostnames =
			domainRows.length > 0 ? domainRows.map((d) => d.hostname) : [site.primaryDomain];
		const opId = crypto.randomUUID();
		const isGit = ['git-static', 'git-docker'].includes(site.type) && nextRuntime.git;

		let op: typeof operations.$inferSelect;
		if (isGit && nextRuntime.git) {
			const existingSecrets = unseal(site.encryptedSecrets) as Record<string, unknown>;
			const prevVars =
				existingSecrets.git_env_vars && typeof existingSecrets.git_env_vars === 'object'
					? (existingSecrets.git_env_vars as Record<string, string>)
					: {};
			const mergedVars = { ...prevVars, ...resolvedEnvVars };
			await tx
				.update(websites)
				.set({
					runtime: nextRuntime,
					encryptedSecrets: seal({ ...existingSecrets, git_env_vars: mergedVars }),
					updatedAt: new Date(),
				})
				.where(eq(websites.id, site.id));

			const deploymentId = crypto.randomUUID();
			const payload = {
				id: opId,
				resource_id: site.id,
				project_id: site.id,
				server_identity: identity,
				docker_id: null,
				request: {
					action: 'git_deploy_operation',
					spec: {
						server_id: site.serverId,
						command: 'deploy',
						deployment_id: deploymentId,
						hostnames,
						repository_url: nextRuntime.git.repositoryUrl,
						branch: nextRuntime.git.branch,
						tag: nextRuntime.git.tag ?? null,
						commit_sha: nextRuntime.git.commitSha ?? null,
						build_strategy: nextRuntime.git.buildStrategy,
						root_directory: nextRuntime.git.rootDirectory,
						build_image: nextRuntime.git.buildImage,
						build_command: nextRuntime.git.buildCommand,
						output_directory: nextRuntime.git.outputDirectory,
						dockerfile_path: nextRuntime.git.dockerfilePath,
						port: nextRuntime.git.port,
						cpu_cores: nextRuntime.cpu_cores,
						memory_mib: nextRuntime.memory_mib,
						restart_policy: nextRuntime.restart_policy,
						env_vars: mergedVars,
						credential: null,
						rollback_image: null,
						rollback_digest: null,
						runtime: nextRuntime,
					},
				},
			};
			const [insertedOp] = await tx
				.insert(operations)
				.values({
					id: opId,
					type: 'git_deploy',
					resourceType: 'website',
					resourceId: site.id,
					serverId: site.serverId,
					requestedBy: actor,
					idempotencyKey: input.idempotencyKey,
					fingerprint: hash,
					payload: seal(payload),
				})
				.returning();
			op = insertedOp!;
			await tx.insert(websiteDeployments).values({
				id: deploymentId,
				websiteId: site.id,
				operationId: opId,
				repositoryUrl: nextRuntime.git.repositoryUrl,
				branch: nextRuntime.git.branch,
				tag: nextRuntime.git.tag ?? null,
				buildStrategy: nextRuntime.git.buildStrategy,
				buildStatus: 'Pending',
				deploymentStatus: 'Pending',
				actor,
				configSnapshot: {
					environment: envRow.name,
					envKeys: Object.keys(mergedVars),
				},
				startedAt: new Date(),
			});
		} else {
			const [infra] = await tx
				.select()
				.from(hostingInfrastructure)
				.where(eq(hostingInfrastructure.serverId, site.serverId));
			if (!infra) throw new ControlError('internal_error');
			await tx
				.update(websites)
				.set({ runtime: nextRuntime, updatedAt: new Date() })
				.where(eq(websites.id, site.id));
			const body = websiteBody(site, identity, hostnames, infra, opId, 'configure', {
				id: site.id,
				idempotencyKey: input.idempotencyKey,
				command: 'configure',
				runtime: nextRuntime,
				purgeData: false,
				purgeDatabase: false,
				acknowledgeNoBackup: false,
			});
			const [insertedOp] = await tx
				.insert(operations)
				.values({
					id: opId,
					type: 'website_configure',
					resourceType: 'website',
					resourceId: site.id,
					serverId: site.serverId,
					requestedBy: actor,
					idempotencyKey: input.idempotencyKey,
					fingerprint: hash,
					payload: seal(body),
				})
				.returning();
			op = insertedOp!;
		}

		const now = new Date();
		const [updatedEnv] = await tx
			.update(websiteEnvironments)
			.set({ pendingRestart: false, lastAppliedAt: now, updatedAt: now, updatedBy: actor })
			.where(eq(websiteEnvironments.id, envRow.id))
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'website.environment.apply',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Pending',
			metadata: {
				environmentId: envRow.id,
				name: envRow.name,
				variableCount: varRows.length,
			},
		});

		return { op, env: publicEnvironment(updatedEnv!, varRows) };
	});

	void ensureWorker();
	return {
		environment: applied.env,
		operation: publicOperation(applied.op),
	};
}
