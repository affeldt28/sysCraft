import '@tanstack/react-start/server-only';
import { checkAgentCompatibility, SYSCRAFT_VERSION } from '@syscraft/api-contract';
import { desc, inArray } from 'drizzle-orm';
import { checkMigrationState, database } from './db';
import {
	backupRepositories,
	operations,
	securityInstallations,
	servers,
	websiteDomains,
} from './db/schema';

export interface DiagnosticIncident {
	area: 'database' | 'agent' | 'docker' | 'proxy' | 'backups' | 'security' | 'operations';
	severity: 'warning' | 'critical';
	resourceId?: string;
	serverId?: string;
	code: string;
	summary: string;
	remediation: string;
}

export async function collectOperationalDiagnostics() {
	const dbHandle = database();
	const incidents: DiagnosticIncident[] = [];
	const checks: Record<string, string> = {};

	try {
		const migration = await checkMigrationState();
		checks.database = 'ok';
		checks.migrations = migration.ok
			? `ok (${migration.applied}/${migration.expected})`
			: `incomplete (${migration.applied}/${migration.expected})`;
		if (!migration.ok) {
			incidents.push({
				area: 'database',
				severity: 'critical',
				code: 'migrations_incomplete',
				summary: `Database migration state ${migration.applied}/${migration.expected} is incomplete.`,
				remediation:
					'Run database initialization inside the control-plane container before serving traffic.',
			});
		}
	} catch {
		checks.database = 'unavailable';
		checks.migrations = 'unknown';
		incidents.push({
			area: 'database',
			severity: 'critical',
			code: 'database_unreachable',
			summary: 'PostgreSQL control-plane database is unreachable.',
			remediation:
				'Verify PostgreSQL service health, credentials in /etc/syscraft/app.env, and network connectivity.',
		});
		return {
			generatedAt: new Date().toISOString(),
			version: SYSCRAFT_VERSION,
			overall: 'critical' as const,
			checks,
			servers: [],
			incidents,
		};
	}

	const encKey = process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY ?? '';
	checks.encryptionKey =
		process.env.NODE_ENV === 'production' && !/^[a-fA-F0-9]{64}$/.test(encKey)
			? 'invalid'
			: 'ok';

	const [serverRows, repoRows, secRows, domainRows, failedOps] = await Promise.all([
		dbHandle.db.select().from(servers),
		dbHandle.db.select().from(backupRepositories),
		dbHandle.db.select().from(securityInstallations),
		dbHandle.db.select().from(websiteDomains),
		dbHandle.db
			.select({
				id: operations.id,
				serverId: operations.serverId,
				type: operations.type,
				status: operations.status,
				errorCode: operations.errorCode,
				safeMessage: operations.safeMessage,
			})
			.from(operations)
			.where(inArray(operations.status, ['Failed', 'Interrupted']))
			.orderBy(desc(operations.createdAt))
			.limit(15),
	]);

	const serverSummaries = serverRows.map((s) => {
		const compat = checkAgentCompatibility(
			s.protocolVersion ?? undefined,
			s.agentVersion ?? undefined,
		);
		if (s.connectionState === 'Offline' || s.connectionState === 'Unavailable') {
			incidents.push({
				area: 'agent',
				severity: 'critical',
				serverId: s.id,
				code: 'agent_unreachable',
				summary: `Server "${s.name}" (${s.connectionState}) has not checked in recently.`,
				remediation:
					s.transportMode === 'outbound'
						? 'Verify syscraft-agent systemd service logs and outbound HTTPS connectivity to the control plane.'
						: 'Verify the local syscraft-agent service and Unix socket /run/syscraft/agent.sock.',
			});
		} else if (s.protocolVersion && !compat.compatible) {
			incidents.push({
				area: 'agent',
				severity: 'critical',
				serverId: s.id,
				code: 'agent_incompatible',
				summary: `Server "${s.name}" agent compatibility check failed: ${compat.reason ?? 'incompatible'}.`,
				remediation:
					'Upgrade the agent binary on the target server to a compatible release.',
			});
		}
		if (s.dockerAvailable === false) {
			incidents.push({
				area: 'docker',
				severity: 'critical',
				serverId: s.id,
				code: 'docker_unavailable',
				summary: `Docker Engine is unavailable on server "${s.name}".`,
				remediation:
					'Check dockerd status and /var/run/docker.sock permissions on the managed server.',
			});
		}
		return {
			id: s.id,
			name: s.name,
			transportMode: s.transportMode,
			connectionState: s.connectionState,
			agentVersion: s.agentVersion,
			protocolVersion: s.protocolVersion,
			compatible: s.protocolVersion ? compat.compatible : null,
			dockerAvailable: s.dockerAvailable,
			lastHeartbeatAt: s.lastHeartbeatAt?.toISOString() ?? null,
		};
	});

	for (const repo of repoRows) {
		if (
			repo.health === 'unavailable' ||
			repo.health === 'error' ||
			repo.health === 'degraded'
		) {
			incidents.push({
				area: 'backups',
				severity: repo.health === 'unavailable' ? 'critical' : 'warning',
				resourceId: repo.id,
				serverId: repo.serverId,
				code: 'backup_repository_unhealthy',
				summary: `Backup repository "${repo.name}" health is ${repo.health}.`,
				remediation:
					'Verify Restic binary availability, destination connectivity, and repository credentials.',
			});
		}
	}

	for (const sec of secRows) {
		const lapi = sec.observed?.lapi;
		if (sec.desired && lapi && lapi !== 'reachable') {
			incidents.push({
				area: 'security',
				severity:
					lapi === 'unavailable' || lapi === 'unauthorized' ? 'critical' : 'warning',
				resourceId: sec.id,
				serverId: sec.serverId,
				code: 'crowdsec_enforcement_degraded',
				summary: `CrowdSec integration on server ${sec.serverId} LAPI state is ${lapi}.`,
				remediation:
					'Inspect CrowdSec LAPI status, bouncer credentials, and Traefik security middleware.',
			});
		}
	}

	for (const domain of domainRows) {
		const certFailed = domain.certificateInspection?.endpoints.some((endpoint) =>
			['expired', 'untrusted', 'unavailable'].includes(endpoint.status),
		);
		if (domain.observedRouting?.tls === 'degraded' || certFailed) {
			incidents.push({
				area: 'proxy',
				severity: 'warning',
				resourceId: domain.websiteId,
				code: 'domain_tls_degraded',
				summary: `Domain "${domain.hostname}" TLS/routing inspection reported an issue.`,
				remediation:
					'Check DNS A/AAAA records, ports 80/443 reachability for ACME HTTP-01, and Traefik routing.',
			});
		}
	}

	for (const op of failedOps) {
		incidents.push({
			area: 'operations',
			severity: op.status === 'Interrupted' ? 'critical' : 'warning',
			resourceId: op.id,
			serverId: op.serverId,
			code: op.errorCode ?? `operation_${op.status.toLowerCase()}`,
			summary: `${op.type} (${op.status}): ${op.safeMessage ?? 'check operation details'}`,
			remediation: 'Inspect the operation record and reconcile host state before retrying.',
		});
	}

	const overall = incidents.some((i) => i.severity === 'critical')
		? ('critical' as const)
		: incidents.length > 0
			? ('degraded' as const)
			: ('healthy' as const);

	return {
		generatedAt: new Date().toISOString(),
		version: SYSCRAFT_VERSION,
		overall,
		checks,
		servers: serverSummaries,
		incidents,
	};
}
