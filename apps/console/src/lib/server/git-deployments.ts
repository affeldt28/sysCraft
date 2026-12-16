import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import {
	type GitCredentialCreate,
	type GitDeploymentRollback,
	type GitDeployTrigger,
	type GitRuntimeConfig,
	type GitWebsiteCreate,
	gitCredentialCreateSchema,
	gitDeploymentRollbackSchema,
	gitDeployTriggerSchema,
	gitWebsiteCreateSchema,
	type PublicDeploymentRecord,
	type PublicGitCredential,
	type WebsiteRuntime,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { database } from './db';
import {
	auditEvents,
	dockerResources,
	gitCredentials,
	hostingInfrastructure,
	operations,
	projects,
	servers,
	websiteDeployments,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { decryptGitCredential, encryptGitCredential, scrubSecretsFromLog } from './git-secrets';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
import { publicWebsite, website } from './websites';

const MAX_LOG_STORAGE_CHARS = 65536;

type DbTx = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

function publicCredential(row: typeof gitCredentials.$inferSelect): PublicGitCredential {
	return {
		id: row.id,
		name: row.name,
		authType: row.authType as 'https_token' | 'ssh_key',
		username: row.username ?? null,
		fingerprint: row.fingerprint,
		hasKnownHosts: Boolean(
			(unseal(row.envelope) as { sshKnownHosts?: string | null }).sshKnownHosts,
		),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

function safeLogExcerpt(raw: string | null | undefined, secrets: string[]): string | null {
	if (!raw) return null;
	return scrubSecretsFromLog(raw, secrets).slice(0, MAX_LOG_STORAGE_CHARS);
}

function publicDeployment(row: typeof websiteDeployments.$inferSelect): PublicDeploymentRecord {
	return {
		id: row.id,
		websiteId: row.websiteId,
		operationId: row.operationId ?? null,
		repositoryUrl: row.repositoryUrl,
		branch: row.branch,
		tag: row.tag ?? null,
		commitSha: row.commitSha ?? null,
		imageTag: row.imageTag ?? null,
		imageDigest: row.imageDigest ?? null,
		buildStrategy: row.buildStrategy as 'static' | 'dockerfile',
		buildStatus: row.buildStatus,
		deploymentStatus: row.deploymentStatus,
		actor: row.actor,
		logExcerpt: row.logExcerpt ?? null,
		rollbackOfDeploymentId: row.rollbackOfDeploymentId ?? null,
		isActive: row.isActive,
		startedAt: row.startedAt?.toISOString() ?? null,
		completedAt: row.completedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

function decodeWebsiteEnvVars(encryptedSecrets: string): Record<string, string> {
	try {
		const decoded = unseal(encryptedSecrets) as { git_env_vars?: unknown };
		if (!decoded.git_env_vars || typeof decoded.git_env_vars !== 'object') return {};
		const result: Record<string, string> = {};
		for (const [key, value] of Object.entries(decoded.git_env_vars)) {
			if (typeof value === 'string') result[key] = value;
		}
		return result;
	} catch {
		return {};
	}
}

function encodeGitWebsiteSecrets(envVars: Record<string, string>): string {
	return seal({
		database_password: '',
		admin_password: '',
		admin_username: '',
		admin_email: '',
		language: 'en_US',
		salts: {},
		git_env_vars: envVars,
	});
}

function gitRuntimeFromConfig(
	git: GitRuntimeConfig,
	cpuCores: number,
	memoryMib: number,
	restartPolicy: 'unless-stopped' | 'always' | 'on-failure' | 'no',
): WebsiteRuntime {
	return {
		type: git.buildStrategy === 'static' ? 'git-static' : 'git-docker',
		version_policy: 'stable',
		php: {
			version: '8.4',
			memory_mib: 128,
			upload_mib: 64,
			execution_seconds: 60,
			opcache: true,
		},
		cpu_cores: cpuCores,
		memory_mib: memoryMib,
		restart_policy: restartPolicy,
		git,
	};
}

async function resolveAgentCredential(credentialId: string | undefined) {
	if (!credentialId) return null;
	const [cred] = await database()
		.db.select()
		.from(gitCredentials)
		.where(and(eq(gitCredentials.id, credentialId), isNull(gitCredentials.deletedAt)));
	if (!cred) throw new ControlError('not_found');
	const decrypted = decryptGitCredential(cred.envelope);
	if (decrypted.authType === 'https_token') {
		return {
			auth_type: 'https_token',
			username: decrypted.username,
			token: decrypted.token,
		};
	}
	return {
		auth_type: 'ssh_key',
		ssh_private_key: decrypted.sshPrivateKey,
		ssh_known_hosts: decrypted.sshKnownHosts,
	};
}

function buildAgentDeploySpec(params: {
	operationId: string;
	websiteId: string;
	serverId: string;
	identity: string;
	command: 'deploy' | 'rollback';
	deploymentId: string;
	hostnames: string[];
	runtime: WebsiteRuntime;
	git: GitRuntimeConfig;
	envVars: Record<string, string>;
	credential: Awaited<ReturnType<typeof resolveAgentCredential>>;
	rollbackImage?: string | null;
	rollbackDigest?: string | null;
}) {
	return {
		id: params.operationId,
		resource_id: params.websiteId,
		project_id: params.websiteId,
		server_identity: params.identity,
		docker_id: null,
		request: {
			action: 'git_deploy_operation',
			spec: {
				server_id: params.serverId,
				command: params.command,
				deployment_id: params.deploymentId,
				hostnames: params.hostnames,
				repository_url: params.git.repositoryUrl,
				branch: params.git.branch,
				tag: params.git.tag ?? null,
				commit_sha: params.git.commitSha ?? null,
				build_strategy: params.git.buildStrategy,
				root_directory: params.git.rootDirectory,
				build_image: params.git.buildImage,
				build_command: params.git.buildCommand,
				output_directory: params.git.outputDirectory,
				dockerfile_path: params.git.dockerfilePath,
				port: params.git.port,
				cpu_cores: params.runtime.cpu_cores,
				memory_mib: params.runtime.memory_mib,
				restart_policy: params.runtime.restart_policy,
				env_vars: params.envVars,
				credential: params.credential,
				rollback_image: params.rollbackImage ?? null,
				rollback_digest: params.rollbackDigest ?? null,
				runtime: params.runtime,
			},
		},
	};
}

export async function listGitCredentials(): Promise<PublicGitCredential[]> {
	const rows = await database()
		.db.select()
		.from(gitCredentials)
		.where(isNull(gitCredentials.deletedAt))
		.orderBy(desc(gitCredentials.createdAt));
	return rows.map(publicCredential);
}

export async function createGitCredential(
	raw: GitCredentialCreate,
	actor: string,
): Promise<PublicGitCredential> {
	const input = gitCredentialCreateSchema.parse(raw);
	const encrypted = encryptGitCredential(
		input.authType === 'https_token'
			? {
					authType: 'https_token',
					username: input.username ?? null,
					token: input.token!,
				}
			: {
					authType: 'ssh_key',
					sshPrivateKey: input.sshPrivateKey!,
					sshKnownHosts: input.sshKnownHosts ?? null,
				},
	);
	const id = crypto.randomUUID();
	const row = await database().db.transaction(async (tx) => {
		const [created] = await tx
			.insert(gitCredentials)
			.values({
				id,
				name: input.name,
				authType: input.authType,
				username: input.authType === 'https_token' ? (input.username ?? null) : null,
				fingerprint: encrypted.fingerprint,
				envelope: encrypted.envelope,
				createdBy: actor,
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'git.credential.create',
			resourceType: 'git_credential',
			resourceId: id,
			result: 'Succeeded',
			metadata: { authType: input.authType, fingerprint: encrypted.fingerprint },
		});
		return created!;
	});
	return publicCredential(row);
}

export async function deleteGitCredential(id: string, actor: string): Promise<{ deleted: true }> {
	await database().db.transaction(async (tx) => {
		const [row] = await tx
			.update(gitCredentials)
			.set({ deletedAt: new Date(), updatedAt: new Date() })
			.where(and(eq(gitCredentials.id, id), isNull(gitCredentials.deletedAt)))
			.returning();
		if (!row) throw new ControlError('not_found');
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'git.credential.delete',
			resourceType: 'git_credential',
			resourceId: id,
			result: 'Succeeded',
			metadata: { authType: row.authType },
		});
	});
	return { deleted: true };
}

export async function listWebsiteDeployments(websiteId: string): Promise<PublicDeploymentRecord[]> {
	await website(websiteId);
	const rows = await database()
		.db.select()
		.from(websiteDeployments)
		.where(eq(websiteDeployments.websiteId, websiteId))
		.orderBy(desc(websiteDeployments.createdAt));
	return rows.map(publicDeployment);
}

export async function listAllDeployments(actorId?: string): Promise<{
	deployments: PublicDeploymentRecord[];
	websites: Array<{
		id: string;
		name: string;
		title: string;
		primaryDomain: string;
		type: string;
		serverName: string;
		provisioningStatus: string;
	}>;
}> {
	const db = database().db;
	const allowedIds = actorId
		? await (await import('./rbac')).accessibleWebsiteIds(actorId, 'websites.read')
		: 'all';
	if (allowedIds !== 'all' && allowedIds.length === 0) {
		return { deployments: [], websites: [] };
	}
	const [depRows, siteRows] = await Promise.all([
		db
			.select()
			.from(websiteDeployments)
			.where(
				allowedIds === 'all'
					? undefined
					: inArray(websiteDeployments.websiteId, allowedIds),
			)
			.orderBy(desc(websiteDeployments.createdAt))
			.limit(100),
		db
			.select({
				id: websites.id,
				name: websites.name,
				title: websites.title,
				primaryDomain: websites.primaryDomain,
				type: websites.type,
				serverName: servers.name,
				provisioningStatus: websites.provisioningStatus,
			})
			.from(websites)
			.innerJoin(servers, eq(servers.id, websites.serverId))
			.where(
				and(
					isNull(websites.deletedAt),
					inArray(websites.type, ['git-static', 'git-docker']),
					allowedIds === 'all' ? undefined : inArray(websites.id, allowedIds),
				),
			)
			.orderBy(desc(websites.createdAt)),
	]);
	return {
		deployments: depRows.map(publicDeployment),
		websites: siteRows,
	};
}

export async function createGitWebsite(raw: GitWebsiteCreate, actor: string) {
	const input = gitWebsiteCreateSchema.parse(raw);
	const host = await server(input.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const credential = await resolveAgentCredential(input.git.credentialId);
	const runtime = gitRuntimeFromConfig(
		input.git,
		input.cpuCores,
		input.memoryMib,
		input.restartPolicy,
	);
	const envVars = input.envVars ?? {};
	const hash = fingerprint({
		name: input.name,
		serverId: input.serverId,
		hostname: input.hostname,
		runtime,
	});

	const created = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(websites)
			.where(eq(websites.creationKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.creationFingerprint !== hash || duplicate.createdBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [op] = await tx
				.select()
				.from(operations)
				.where(eq(operations.idempotencyKey, input.idempotencyKey));
			const [dep] = await tx
				.select()
				.from(websiteDeployments)
				.where(eq(websiteDeployments.websiteId, duplicate.id))
				.orderBy(desc(websiteDeployments.createdAt));
			if (!op || !dep) throw new ControlError('internal_error');
			return { site: duplicate, op, dep };
		}

		const [conflictDomain] = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.hostname, input.hostname));
		if (conflictDomain) throw new ControlError('conflict');

		if (input.projectId) {
			const [project] = await tx
				.select({ id: projects.id })
				.from(projects)
				.where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)));
			if (!project) throw new ControlError('not_found');
		}

		const websiteId = crypto.randomUUID();
		const operationId = crypto.randomUUID();
		const deploymentId = crypto.randomUUID();

		await tx.insert(dockerResources).values({
			id: websiteId,
			serverId: input.serverId,
			serverIdentity: identity,
			projectId: websiteId,
			kind: 'website',
			name: input.name,
		});
		await tx
			.insert(hostingInfrastructure)
			.values({
				serverId: input.serverId,
				encryptedSecrets: seal({ database_password: randomBytes(32).toString('hex') }),
			})
			.onConflictDoNothing();

		const [site] = await tx
			.insert(websites)
			.values({
				id: websiteId,
				name: input.name,
				type: runtime.type,
				title: input.title ?? input.name,
				description: input.description,
				primaryDomain: input.hostname,
				serverId: input.serverId,
				projectId: input.projectId ?? null,
				runtime,
				createdBy: actor,
				creationKey: input.idempotencyKey,
				creationFingerprint: hash,
				encryptedSecrets: encodeGitWebsiteSecrets(envVars),
			})
			.returning();

		await tx.insert(websiteDomains).values({
			hostname: input.hostname,
			websiteId,
			primary: true,
		});

		const payload = buildAgentDeploySpec({
			operationId,
			websiteId,
			serverId: input.serverId,
			identity,
			command: 'deploy',
			deploymentId,
			hostnames: [input.hostname],
			runtime,
			git: input.git,
			envVars,
			credential,
		});

		const [op] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'git_deploy',
				resourceType: 'website',
				resourceId: websiteId,
				serverId: input.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(payload),
			})
			.returning();

		const [dep] = await tx
			.insert(websiteDeployments)
			.values({
				id: deploymentId,
				websiteId,
				operationId,
				repositoryUrl: input.git.repositoryUrl,
				branch: input.git.branch,
				tag: input.git.tag ?? null,
				commitSha: input.git.commitSha ?? null,
				buildStrategy: input.git.buildStrategy,
				buildStatus: 'Pending',
				deploymentStatus: 'Pending',
				actor,
				configSnapshot: {
					buildStrategy: input.git.buildStrategy,
					rootDirectory: input.git.rootDirectory,
					port: input.git.port,
					envKeys: Object.keys(envVars),
				},
				startedAt: new Date(),
			})
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'git.website.create',
			resourceType: 'website',
			resourceId: websiteId,
			result: 'Pending',
			metadata: {
				serverId: input.serverId,
				buildStrategy: input.git.buildStrategy,
				deploymentId,
			},
		});

		return { site: site!, op: op!, dep: dep! };
	});

	void ensureWorker();
	return {
		website: publicWebsite(created.site),
		deployment: publicDeployment(created.dep),
		operation: publicOperation(created.op),
	};
}

export async function triggerGitDeployment(raw: GitDeployTrigger, actor: string) {
	const input = gitDeployTriggerSchema.parse(raw);
	const site = await website(input.websiteId);
	if (site.deletedAt || !['git-static', 'git-docker'].includes(site.type) || !site.runtime.git) {
		throw new ControlError('validation_error');
	}
	const host = await server(site.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const nextGit: GitRuntimeConfig = {
		...site.runtime.git,
		branch: input.branch ?? site.runtime.git.branch,
		tag: input.tag ?? site.runtime.git.tag,
		commitSha: input.commitSha ?? undefined,
	};
	const credential = await resolveAgentCredential(nextGit.credentialId);
	const existingEnvVars = decodeWebsiteEnvVars(site.encryptedSecrets);
	const mergedEnvVars = input.envVars
		? { ...existingEnvVars, ...input.envVars }
		: existingEnvVars;
	const runtime: WebsiteRuntime = { ...site.runtime, git: nextGit };
	const hash = fingerprint({
		websiteId: site.id,
		branch: nextGit.branch,
		tag: nextGit.tag ?? null,
		commitSha: nextGit.commitSha ?? null,
		envKeys: Object.keys(mergedEnvVars),
	});

	const created = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [dep] = await tx
				.select()
				.from(websiteDeployments)
				.where(eq(websiteDeployments.operationId, duplicate.id));
			if (!dep) throw new ControlError('internal_error');
			return { op: duplicate, dep };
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
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, site.id));
		const hostnames =
			domainRows.length > 0 ? domainRows.map((d) => d.hostname) : [site.primaryDomain];

		if (input.envVars) {
			await tx
				.update(websites)
				.set({
					runtime,
					encryptedSecrets: encodeGitWebsiteSecrets(mergedEnvVars),
					updatedAt: new Date(),
				})
				.where(eq(websites.id, site.id));
		}

		const operationId = crypto.randomUUID();
		const deploymentId = crypto.randomUUID();
		const payload = buildAgentDeploySpec({
			operationId,
			websiteId: site.id,
			serverId: site.serverId,
			identity,
			command: 'deploy',
			deploymentId,
			hostnames,
			runtime,
			git: nextGit,
			envVars: mergedEnvVars,
			credential,
		});

		const [op] = await tx
			.insert(operations)
			.values({
				id: operationId,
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

		const [dep] = await tx
			.insert(websiteDeployments)
			.values({
				id: deploymentId,
				websiteId: site.id,
				operationId,
				repositoryUrl: nextGit.repositoryUrl,
				branch: nextGit.branch,
				tag: nextGit.tag ?? null,
				commitSha: nextGit.commitSha ?? null,
				buildStrategy: nextGit.buildStrategy,
				buildStatus: 'Pending',
				deploymentStatus: 'Pending',
				actor,
				configSnapshot: {
					buildStrategy: nextGit.buildStrategy,
					rootDirectory: nextGit.rootDirectory,
					port: nextGit.port,
					envKeys: Object.keys(mergedEnvVars),
				},
				startedAt: new Date(),
			})
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'git.deploy.trigger',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Pending',
			metadata: {
				deploymentId,
				branch: nextGit.branch,
				...(nextGit.tag ? { tag: nextGit.tag } : {}),
			},
		});

		return { op: op!, dep: dep! };
	});

	void ensureWorker();
	return {
		deployment: publicDeployment(created.dep),
		operation: publicOperation(created.op),
	};
}

export async function rollbackGitDeployment(raw: GitDeploymentRollback, actor: string) {
	const input = gitDeploymentRollbackSchema.parse(raw);
	const site = await website(input.websiteId);
	if (site.deletedAt || !['git-static', 'git-docker'].includes(site.type) || !site.runtime.git) {
		throw new ControlError('validation_error');
	}
	const host = await server(site.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const envVars = decodeWebsiteEnvVars(site.encryptedSecrets);

	const created = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [target] = await tx
			.select()
			.from(websiteDeployments)
			.where(
				and(
					eq(websiteDeployments.id, input.deploymentId),
					eq(websiteDeployments.websiteId, site.id),
				),
			);
		if (!target) throw new ControlError('not_found');
		if (target.deploymentStatus !== 'Succeeded' || !target.imageTag) {
			throw new ControlError('validation_error');
		}
		const hash = fingerprint({
			websiteId: site.id,
			targetId: target.id,
			imageTag: target.imageTag,
		});

		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [dep] = await tx
				.select()
				.from(websiteDeployments)
				.where(eq(websiteDeployments.operationId, duplicate.id));
			if (!dep) throw new ControlError('internal_error');
			return { op: duplicate, dep };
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
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, site.id));
		const hostnames =
			domainRows.length > 0 ? domainRows.map((d) => d.hostname) : [site.primaryDomain];

		const operationId = crypto.randomUUID();
		const deploymentId = crypto.randomUUID();
		const payload = buildAgentDeploySpec({
			operationId,
			websiteId: site.id,
			serverId: site.serverId,
			identity,
			command: 'rollback',
			deploymentId,
			hostnames,
			runtime: site.runtime,
			git: {
				...site.runtime.git!,
				branch: target.branch,
				tag: target.tag ?? undefined,
				commitSha: target.commitSha ?? undefined,
			},
			envVars,
			credential: null,
			rollbackImage: target.imageTag,
			rollbackDigest: target.imageDigest,
		});

		const [op] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'git_rollback',
				resourceType: 'website',
				resourceId: site.id,
				serverId: site.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(payload),
			})
			.returning();

		const [dep] = await tx
			.insert(websiteDeployments)
			.values({
				id: deploymentId,
				websiteId: site.id,
				operationId,
				repositoryUrl: target.repositoryUrl,
				branch: target.branch,
				tag: target.tag,
				commitSha: target.commitSha,
				imageTag: target.imageTag,
				imageDigest: target.imageDigest,
				buildStrategy: target.buildStrategy as 'static' | 'dockerfile',
				buildStatus: 'Succeeded',
				deploymentStatus: 'Pending',
				actor,
				configSnapshot: target.configSnapshot,
				rollbackOfDeploymentId: target.id,
				startedAt: new Date(),
			})
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'git.deploy.rollback',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Pending',
			metadata: { deploymentId, targetDeploymentId: target.id },
		});

		return { op: op!, dep: dep! };
	});

	void ensureWorker();
	return {
		deployment: publicDeployment(created.dep),
		operation: publicOperation(created.op),
	};
}

export async function finishGitDeployment(
	tx: DbTx,
	row: typeof operations.$inferSelect,
	receipt: { status: string; result?: unknown; code?: string | null },
) {
	const [dep] = await tx
		.select()
		.from(websiteDeployments)
		.where(eq(websiteDeployments.operationId, row.id));
	if (!dep) return;

	const meta =
		receipt.result && typeof receipt.result === 'object'
			? (receipt.result as {
					commit_sha?: unknown;
					image_tag?: unknown;
					image_digest?: unknown;
					build_status?: unknown;
					deployment_status?: unknown;
					log_excerpt?: unknown;
				})
			: {};

	const [site] = await tx
		.select({ encryptedSecrets: websites.encryptedSecrets })
		.from(websites)
		.where(eq(websites.id, row.resourceId));
	const secrets = site ? Object.values(decodeWebsiteEnvVars(site.encryptedSecrets)) : [];

	const succeeded = receipt.status === 'Succeeded';
	const commitSha = typeof meta.commit_sha === 'string' ? meta.commit_sha : dep.commitSha;
	const imageTag = typeof meta.image_tag === 'string' ? meta.image_tag : dep.imageTag;
	const imageDigest = typeof meta.image_digest === 'string' ? meta.image_digest : dep.imageDigest;
	const buildStatus =
		typeof meta.build_status === 'string'
			? meta.build_status
			: succeeded
				? 'Succeeded'
				: 'Failed';
	const deploymentStatus =
		typeof meta.deployment_status === 'string'
			? meta.deployment_status
			: succeeded
				? 'Succeeded'
				: 'Failed';
	const logExcerpt = safeLogExcerpt(
		typeof meta.log_excerpt === 'string'
			? meta.log_excerpt
			: receipt.code
				? `Operation ended with error: ${receipt.code}`
				: null,
		secrets,
	);

	if (succeeded) {
		await tx
			.update(websiteDeployments)
			.set({ isActive: false })
			.where(
				and(
					eq(websiteDeployments.websiteId, row.resourceId),
					ne(websiteDeployments.id, dep.id),
					eq(websiteDeployments.isActive, true),
				),
			);
	}

	await tx
		.update(websiteDeployments)
		.set({
			commitSha,
			imageTag,
			imageDigest,
			buildStatus,
			deploymentStatus,
			logExcerpt,
			isActive: succeeded,
			completedAt: new Date(),
		})
		.where(eq(websiteDeployments.id, dep.id));
}
