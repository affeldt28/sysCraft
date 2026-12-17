import '@tanstack/react-start/server-only';
import {
	type MaintenancePolicyUpsert,
	type MaintenanceRunTrigger,
	maintenancePolicyUpsertSchema,
	maintenanceRunTriggerSchema,
	type PublicMaintenancePolicy,
	type PublicMaintenanceRun,
} from '@syscraft/api-contract';
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { nextBackupRun, parseBackupCron } from './backup-schedule';
import { managedWebsiteDatabase } from './database-websites';
import { database } from './db';
import {
	auditEvents,
	backupRuns,
	backupSnapshots,
	hostingInfrastructure,
	maintenancePolicies,
	maintenanceRuns,
	operations,
	servers,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { createNotification } from './notifications';
import { fingerprint, seal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
import { publicWebsite, website, websiteBody } from './websites';

type DbTx = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

function publicPolicy(row: typeof maintenancePolicies.$inferSelect): PublicMaintenancePolicy {
	return {
		id: row.id,
		websiteId: row.websiteId,
		enabled: row.enabled,
		scheduleCron: row.scheduleCron,
		timezone: row.timezone,
		coreMode: row.coreMode as PublicMaintenancePolicy['coreMode'],
		containerAutoUpdate: row.containerAutoUpdate,
		pluginMode: row.pluginMode as PublicMaintenancePolicy['pluginMode'],
		themeMode: row.themeMode as PublicMaintenancePolicy['themeMode'],
		requireBackup: row.requireBackup,
		backupMaxAgeHours: row.backupMaxAgeHours,
		lastRunAt: row.lastRunAt?.toISOString() ?? null,
		nextRunAt: row.nextRunAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

function publicRun(
	row: typeof maintenanceRuns.$inferSelect,
	site?: { name: string; primaryDomain: string },
): PublicMaintenanceRun {
	return {
		id: row.id,
		websiteId: row.websiteId,
		websiteName: site?.name,
		primaryDomain: site?.primaryDomain,
		policyId: row.policyId ?? null,
		trigger: row.trigger as PublicMaintenanceRun['trigger'],
		status: row.status as PublicMaintenanceRun['status'],
		scopes: row.scopes,
		operationIds: row.operationIds,
		summary: row.summary ?? null,
		errorMessage: row.errorMessage ?? null,
		startedAt: row.startedAt.toISOString(),
		completedAt: row.completedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

function extractPendingUpdates(observation: Record<string, unknown> | null | undefined) {
	const wp =
		observation?.wordpress && typeof observation.wordpress === 'object'
			? (observation.wordpress as {
					core_updates?: unknown;
					plugins?: unknown;
					themes?: unknown;
				})
			: null;
	const coreUpdates = Array.isArray(wp?.core_updates)
		? wp.core_updates.filter((v): v is string => typeof v === 'string')
		: [];
	const plugins = Array.isArray(wp?.plugins)
		? wp.plugins
				.filter(
					(item): item is Record<string, unknown> =>
						Boolean(item) && typeof item === 'object',
				)
				.filter((p) => p.update === 'available' || Boolean(p.update_version))
				.map((p) => String(p.name ?? p.slug ?? 'unknown'))
		: [];
	const themes = Array.isArray(wp?.themes)
		? wp.themes
				.filter(
					(item): item is Record<string, unknown> =>
						Boolean(item) && typeof item === 'object',
				)
				.filter((t) => t.update === 'available' || Boolean(t.update_version))
				.map((t) => String(t.name ?? t.slug ?? 'unknown'))
		: [];
	return { coreUpdates, plugins, themes };
}

async function hasRecentBackup(
	tx: DbTx,
	websiteId: string,
	serverId: string,
	maxAgeHours: number,
	now: Date,
	websiteOnly = false,
): Promise<boolean> {
	const cutoff = new Date(now.getTime() - maxAgeHours * 60 * 60 * 1000);
	const [recent] = await tx
		.select({ id: backupRuns.id })
		.from(backupRuns)
		.leftJoin(backupSnapshots, eq(backupSnapshots.runId, backupRuns.id))
		.where(
			and(
				websiteOnly
					? and(
							eq(backupRuns.resourceId, websiteId),
							eq(backupSnapshots.resourceType, 'website'),
							isNull(backupSnapshots.forgottenAt),
							inArray(backupSnapshots.verification, [
								'metadata_verified',
								'repository_checked',
								'restore_tested',
							]),
						)
					: or(eq(backupRuns.resourceId, websiteId), eq(backupRuns.resourceId, serverId)),
				eq(backupRuns.status, 'Succeeded'),
				gte(backupRuns.completedAt, cutoff),
			),
		)
		.limit(1);
	return Boolean(recent);
}

export async function upsertMaintenancePolicy(
	raw: MaintenancePolicyUpsert,
	actor: string,
): Promise<PublicMaintenancePolicy> {
	const input = maintenancePolicyUpsertSchema.parse(raw);
	try {
		parseBackupCron(input.scheduleCron);
	} catch {
		throw new ControlError('validation_error');
	}
	let nextRun: Date | null = null;
	if (input.enabled) {
		try {
			nextRun = nextBackupRun(input.scheduleCron, input.timezone, new Date());
		} catch {
			throw new ControlError('validation_error');
		}
	}

	const site = await website(input.websiteId);
	if (site.type !== 'wordpress' || site.deletedAt || site.desiredState === 'deleted') {
		throw new ControlError('validation_error');
	}

	const saved = await database().db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(maintenancePolicies)
			.where(eq(maintenancePolicies.websiteId, site.id));
		const id = existing?.id ?? crypto.randomUUID();
		const now = new Date();
		const [row] = await tx
			.insert(maintenancePolicies)
			.values({
				id,
				websiteId: site.id,
				enabled: input.enabled,
				scheduleCron: input.scheduleCron,
				timezone: input.timezone,
				coreMode: input.coreMode,
				containerAutoUpdate: input.containerAutoUpdate ?? false,
				pluginMode: input.pluginMode,
				themeMode: input.themeMode,
				requireBackup: input.requireBackup,
				backupMaxAgeHours: input.backupMaxAgeHours,
				nextRunAt: nextRun,
				updatedBy: actor,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: maintenancePolicies.websiteId,
				set: {
					enabled: input.enabled,
					scheduleCron: input.scheduleCron,
					timezone: input.timezone,
					coreMode: input.coreMode,
					...(input.containerAutoUpdate !== undefined
						? { containerAutoUpdate: input.containerAutoUpdate }
						: {}),
					pluginMode: input.pluginMode,
					themeMode: input.themeMode,
					requireBackup: input.requireBackup,
					backupMaxAgeHours: input.backupMaxAgeHours,
					nextRunAt: nextRun,
					updatedBy: actor,
					updatedAt: now,
				},
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'maintenance.policy.upsert',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Succeeded',
			metadata: {
				enabled: input.enabled,
				coreMode: input.coreMode,
				pluginMode: input.pluginMode,
				themeMode: input.themeMode,
			},
		});
		return row!;
	});

	return publicPolicy(saved);
}

export async function getWebsiteMaintenance(websiteId: string) {
	const site = await website(websiteId);
	const db = database().db;
	const [policy] = await db
		.select()
		.from(maintenancePolicies)
		.where(eq(maintenancePolicies.websiteId, websiteId));
	const runs = await db
		.select()
		.from(maintenanceRuns)
		.where(eq(maintenanceRuns.websiteId, websiteId))
		.orderBy(desc(maintenanceRuns.createdAt))
		.limit(50);

	return {
		website: publicWebsite(site),
		policy: policy ? publicPolicy(policy) : null,
		runs: runs.map((r) => publicRun(r, { name: site.name, primaryDomain: site.primaryDomain })),
		pendingUpdates: extractPendingUpdates(site.observation),
	};
}

export async function listMaintenanceOverview(actorId?: string) {
	const db = database().db;
	const allowedIds = actorId
		? await (await import('./rbac')).accessibleWebsiteIds(actorId, 'websites.read')
		: 'all';
	if (allowedIds !== 'all' && allowedIds.length === 0) {
		return { schedules: [], pendingSites: [], runs: [], failedRuns: [] };
	}
	const [wpSites, policyRows, runRows] = await Promise.all([
		db
			.select({
				id: websites.id,
				name: websites.name,
				primaryDomain: websites.primaryDomain,
				serverId: websites.serverId,
				serverName: servers.name,
				observedState: websites.observedState,
				observation: websites.observation,
			})
			.from(websites)
			.innerJoin(servers, eq(servers.id, websites.serverId))
			.where(
				and(
					eq(websites.type, 'wordpress'),
					isNull(websites.deletedAt),
					allowedIds === 'all' ? undefined : inArray(websites.id, allowedIds),
				),
			)
			.orderBy(desc(websites.createdAt)),
		db
			.select()
			.from(maintenancePolicies)
			.where(
				allowedIds === 'all'
					? undefined
					: inArray(maintenancePolicies.websiteId, allowedIds),
			)
			.orderBy(desc(maintenancePolicies.updatedAt)),
		db
			.select()
			.from(maintenanceRuns)
			.where(
				allowedIds === 'all' ? undefined : inArray(maintenanceRuns.websiteId, allowedIds),
			)
			.orderBy(desc(maintenanceRuns.createdAt))
			.limit(100),
	]);

	const siteById = new Map(wpSites.map((s) => [s.id, s]));
	const schedules = policyRows.flatMap((p) => {
		const site = siteById.get(p.websiteId);
		if (!site) return [];
		return [
			{
				...publicPolicy(p),
				websiteName: site.name,
				primaryDomain: site.primaryDomain,
				serverName: site.serverName,
			},
		];
	});

	const pendingSites = wpSites
		.map((s) => ({
			websiteId: s.id,
			websiteName: s.name,
			primaryDomain: s.primaryDomain,
			serverName: s.serverName,
			...extractPendingUpdates(s.observation),
		}))
		.filter((s) => s.coreUpdates.length > 0 || s.plugins.length > 0 || s.themes.length > 0);

	const runs = runRows
		.filter((r) => siteById.has(r.websiteId))
		.map((r) => publicRun(r, siteById.get(r.websiteId)));
	const failedRuns = runs.filter((r) => r.status === 'Failed');

	return {
		schedules,
		pendingSites,
		runs,
		failedRuns,
	};
}

export async function runWebsiteMaintenance(raw: MaintenanceRunTrigger, actor: string) {
	const input = maintenanceRunTriggerSchema.parse(raw);
	const site = await website(input.websiteId);
	if (site.type !== 'wordpress' || site.deletedAt || site.desiredState === 'deleted') {
		throw new ControlError('validation_error');
	}
	const host = await server(site.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const wordpressCommand = input.checkOnly
		? 'core_check'
		: input.scopes.includes('core')
			? 'core_update'
			: 'core_check';
	const hash = fingerprint({
		websiteId: site.id,
		scopes: input.scopes,
		checkOnly: input.checkOnly,
	});

	const result = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [existingRun] = await tx
				.select()
				.from(maintenanceRuns)
				.where(eq(maintenanceRuns.websiteId, site.id))
				.orderBy(desc(maintenanceRuns.createdAt))
				.limit(1);
			return { op: duplicate, run: existingRun! };
		}

		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, site.id),
					or(
						inArray(operations.status, ['Pending', 'Running', 'Waiting']),
						eq(operations.manualIntervention, true),
					),
				),
			);
		if (busy) throw new ControlError('conflict');

		const [policy] = await tx
			.select()
			.from(maintenancePolicies)
			.where(eq(maintenancePolicies.websiteId, site.id));

		const now = new Date();
		if (
			!input.checkOnly &&
			(policy?.requireBackup ?? true) &&
			!(await hasRecentBackup(
				tx,
				site.id,
				site.serverId,
				policy?.backupMaxAgeHours ?? 24,
				now,
			))
		) {
			const runId = crypto.randomUUID();
			await tx.insert(maintenanceRuns).values({
				id: runId,
				websiteId: site.id,
				policyId: policy?.id ?? null,
				trigger: 'manual',
				status: 'Failed',
				scopes: input.scopes,
				operationIds: [],
				errorMessage: 'Recent verified backup is required before applying updates.',
				startedAt: now,
				completedAt: now,
			});
			await createNotification(tx, {
				category: 'maintenance',
				severity: 'warning',
				resourceType: 'website',
				resourceId: site.id,
				title: `Maintenance blocked for ${site.name}`,
				message:
					'Automatic/manual WordPress update blocked because no recent succeeded backup was found.',
			});
			throw new ControlError('validation_error');
		}

		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, site.serverId));
		if (!infra) throw new ControlError('internal_error');
		const domains = await tx
			.select({ hostname: websiteDomains.hostname })
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, site.id));
		const hostnames =
			domains.length > 0 ? domains.map((d) => d.hostname) : [site.primaryDomain];

		const opId = crypto.randomUUID();
		const runId = crypto.randomUUID();
		const body = websiteBody(site, identity, hostnames, infra, opId, 'wordpress', {
			id: site.id,
			idempotencyKey: input.idempotencyKey,
			command: 'wordpress',
			wordpressCommand,
			purgeData: false,
			purgeDatabase: false,
			acknowledgeNoBackup: !policy?.requireBackup,
		});

		const [op] = await tx
			.insert(operations)
			.values({
				id: opId,
				type: 'website_wordpress',
				resourceType: 'website',
				resourceId: site.id,
				serverId: site.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();

		const [run] = await tx
			.insert(maintenanceRuns)
			.values({
				id: runId,
				websiteId: site.id,
				policyId: policy?.id ?? null,
				trigger: 'manual',
				status: 'Running',
				scopes: input.scopes,
				operationIds: [opId],
				summary: input.checkOnly
					? 'Checking available WordPress updates'
					: 'Running updates',
				startedAt: now,
			})
			.returning();

		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'maintenance.run',
			resourceType: 'website',
			resourceId: site.id,
			result: 'Pending',
			metadata: { runId, command: wordpressCommand },
		});

		return { op: op!, run: run! };
	});

	void ensureWorker();
	return {
		run: publicRun(result.run, { name: site.name, primaryDomain: site.primaryDomain }),
		operation: publicOperation(result.op),
	};
}

export async function scheduleMaintenance(now = new Date()): Promise<number> {
	let queued = 0;
	await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const due = await tx
			.select({
				policy: maintenancePolicies,
				site: websites,
				host: servers,
			})
			.from(maintenancePolicies)
			.innerJoin(websites, eq(websites.id, maintenancePolicies.websiteId))
			.innerJoin(servers, eq(servers.id, websites.serverId))
			.where(
				and(
					eq(maintenancePolicies.enabled, true),
					lte(maintenancePolicies.nextRunAt, now),
					eq(websites.type, 'wordpress'),
					isNull(websites.deletedAt),
					eq(websites.desiredState, 'running'),
				),
			);

		for (const { policy, site, host } of due) {
			let nextRun: Date | null = null;
			try {
				nextRun = nextBackupRun(policy.scheduleCron, policy.timezone, now);
			} catch {
				nextRun = new Date(now.getTime() + 24 * 60 * 60 * 1000);
			}

			await tx
				.update(maintenancePolicies)
				.set({ lastRunAt: now, nextRunAt: nextRun, updatedAt: now })
				.where(eq(maintenancePolicies.id, policy.id));

			const [busy] = await tx
				.select({ id: operations.id })
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, site.id),
						or(
							inArray(operations.status, ['Pending', 'Running', 'Waiting']),
							eq(operations.manualIntervention, true),
						),
					),
				);
			if (busy) {
				await tx.insert(maintenanceRuns).values({
					id: crypto.randomUUID(),
					websiteId: site.id,
					policyId: policy.id,
					trigger: 'scheduled',
					status: 'Skipped',
					scopes: ['core', 'plugins', 'themes'],
					operationIds: [],
					summary:
						'Skipped scheduled maintenance while another operation holds the resource lock.',
					startedAt: now,
					completedAt: now,
				});
				continue;
			}

			const wantsAutoUpdate =
				policy.containerAutoUpdate ||
				policy.coreMode === 'auto' ||
				policy.pluginMode === 'auto' ||
				policy.themeMode === 'auto';
			if (
				wantsAutoUpdate &&
				policy.requireBackup &&
				!(await hasRecentBackup(
					tx,
					site.id,
					site.serverId,
					policy.backupMaxAgeHours,
					now,
					policy.containerAutoUpdate,
				))
			) {
				await tx.insert(maintenanceRuns).values({
					id: crypto.randomUUID(),
					websiteId: site.id,
					policyId: policy.id,
					trigger: 'scheduled',
					status: 'Failed',
					scopes: ['core', 'plugins', 'themes'],
					operationIds: [],
					errorMessage: `No verified backup found within the last ${policy.backupMaxAgeHours} hours.`,
					startedAt: now,
					completedAt: now,
				});
				await createNotification(tx, {
					category: 'maintenance',
					severity: 'warning',
					resourceType: 'website',
					resourceId: site.id,
					title: `Scheduled maintenance skipped for ${site.name}`,
					message: `Automatic updates require a verified backup within ${policy.backupMaxAgeHours}h.`,
				});
				continue;
			}

			const identity = host.agentIdentity ?? (await resolveAgentIdentity(host.endpointRef));
			const [infra] = await tx
				.select()
				.from(hostingInfrastructure)
				.where(eq(hostingInfrastructure.serverId, site.serverId));
			if (!identity || !infra) {
				await tx.insert(maintenanceRuns).values({
					id: crypto.randomUUID(),
					websiteId: site.id,
					policyId: policy.id,
					trigger: 'scheduled',
					status: 'Failed',
					scopes: ['core', 'plugins', 'themes'],
					operationIds: [],
					errorMessage:
						'Target server agent identity or hosting infrastructure unavailable.',
					startedAt: now,
					completedAt: now,
				});
				continue;
			}

			const domains = await tx
				.select({ hostname: websiteDomains.hostname })
				.from(websiteDomains)
				.where(eq(websiteDomains.websiteId, site.id));
			const hostnames =
				domains.length > 0 ? domains.map((d) => d.hostname) : [site.primaryDomain];
			const command = policy.coreMode === 'auto' ? 'core_update' : 'core_check';
			const refreshContainer = policy.containerAutoUpdate;
			const managed = await managedWebsiteDatabase(tx, site).catch((error: unknown) => {
				if (error instanceof ControlError) return undefined;
				throw error;
			});
			const [databaseBusy] = managed
				? await tx
						.select({ id: operations.id })
						.from(operations)
						.where(
							and(
								eq(operations.resourceId, managed.instance_id),
								or(
									inArray(operations.status, ['Pending', 'Running', 'Waiting']),
									eq(operations.manualIntervention, true),
								),
							),
						)
						.limit(1)
				: [];
			if (managed === undefined || databaseBusy) {
				await tx.insert(maintenanceRuns).values({
					id: crypto.randomUUID(),
					websiteId: site.id,
					policyId: policy.id,
					trigger: 'scheduled',
					status: 'Skipped',
					scopes: refreshContainer ? ['container'] : ['core', 'plugins', 'themes'],
					operationIds: [],
					summary: 'The website database is busy or unavailable.',
					startedAt: now,
					completedAt: now,
				});
				continue;
			}
			const opId = crypto.randomUUID();
			const body = websiteBody(
				site,
				identity,
				hostnames,
				infra,
				opId,
				refreshContainer ? 'configure' : 'wordpress',
				{
					id: site.id,
					idempotencyKey: `maint-${policy.id}-${now.getTime()}-${opId.slice(0, 8)}`,
					command: 'wordpress',
					wordpressCommand: command,
					purgeData: false,
					purgeDatabase: false,
					acknowledgeNoBackup: true,
				},
			);
			Object.assign(body.request.spec, {
				managed_database: managed,
				...(refreshContainer
					? {
							refresh_image: true,
							wordpress_command:
								policy.coreMode === 'manual' &&
								policy.pluginMode === 'manual' &&
								policy.themeMode === 'manual'
									? null
									: command,
						}
					: {}),
			});

			await tx.insert(operations).values({
				id: opId,
				type: refreshContainer ? 'website_container_maintenance' : 'website_wordpress',
				resourceType: 'website',
				resourceId: site.id,
				serverId: site.serverId,
				requestedBy: policy.updatedBy,
				idempotencyKey: `maint-${policy.id}-${now.getTime()}-${opId.slice(0, 8)}`,
				fingerprint: fingerprint({ policyId: policy.id, command, at: now.toISOString() }),
				payload: seal(body),
			});
			await tx.insert(maintenanceRuns).values({
				id: crypto.randomUUID(),
				websiteId: site.id,
				policyId: policy.id,
				trigger: 'scheduled',
				status: 'Running',
				scopes: [
					...(refreshContainer ? ['container'] : []),
					...(policy.coreMode !== 'manual' ? ['core'] : []),
					...(policy.pluginMode !== 'manual' ? ['plugins'] : []),
					...(policy.themeMode !== 'manual' ? ['themes'] : []),
				],
				operationIds: [opId],
				summary: refreshContainer
					? 'Scheduled WordPress container refresh started'
					: command === 'core_update'
						? 'Scheduled WordPress update started'
						: 'Scheduled WordPress update check started',
				startedAt: now,
			});
			queued++;
		}
	});
	return queued;
}

export async function finishMaintenanceOperation(
	tx: DbTx,
	row: typeof operations.$inferSelect,
	receipt: { status: string; code?: string | null; result?: unknown },
) {
	const activeRuns = await tx
		.select()
		.from(maintenanceRuns)
		.where(
			and(
				eq(maintenanceRuns.websiteId, row.resourceId),
				inArray(maintenanceRuns.status, ['Pending', 'Running']),
			),
		);
	const matchingRun = activeRuns.find((run) => run.operationIds.includes(row.id));
	if (!matchingRun) return;

	const [site] = await tx
		.select({ id: websites.id, name: websites.name, observation: websites.observation })
		.from(websites)
		.where(eq(websites.id, row.resourceId));
	const succeeded = receipt.status === 'Succeeded';
	const completedAt = new Date();

	if (!succeeded) {
		const message = receipt.code
			? `WordPress maintenance failed (${receipt.code.replaceAll('_', ' ')})`
			: 'WordPress maintenance operation failed';
		await tx
			.update(maintenanceRuns)
			.set({
				status: 'Failed',
				errorMessage: message,
				completedAt,
			})
			.where(eq(maintenanceRuns.id, matchingRun.id));
		await createNotification(tx, {
			category: 'maintenance',
			severity: 'critical',
			resourceType: 'website',
			resourceId: row.resourceId,
			title: `Maintenance failed on ${site?.name ?? row.resourceId}`,
			message,
		});
		return;
	}

	const obs =
		receipt.result && typeof receipt.result === 'object'
			? (receipt.result as Record<string, unknown>)
			: site?.observation;
	const pending = extractPendingUpdates(obs);
	const pendingCount =
		pending.coreUpdates.length + pending.plugins.length + pending.themes.length;

	await tx
		.update(maintenanceRuns)
		.set({
			status: 'Succeeded',
			summary: matchingRun.scopes.includes('container')
				? 'WordPress container image verified and refreshed if needed.'
				: pendingCount > 0
					? `Check completed; ${pendingCount} available update(s) detected.`
					: 'Maintenance completed cleanly; no pending updates reported.',
			completedAt,
		})
		.where(eq(maintenanceRuns.id, matchingRun.id));

	if (pendingCount > 0 && matchingRun.policyId) {
		const [policy] = await tx
			.select()
			.from(maintenancePolicies)
			.where(eq(maintenancePolicies.id, matchingRun.policyId));
		if (
			policy &&
			(policy.coreMode === 'notify' ||
				policy.pluginMode === 'notify' ||
				policy.themeMode === 'notify')
		) {
			await createNotification(tx, {
				category: 'maintenance',
				severity: 'info',
				resourceType: 'website',
				resourceId: row.resourceId,
				title: `WordPress updates available for ${site?.name ?? row.resourceId}`,
				message: `Detected ${pending.coreUpdates.length} core, ${pending.plugins.length} plugin, and ${pending.themes.length} theme updates.`,
			});
		}
	}
}
