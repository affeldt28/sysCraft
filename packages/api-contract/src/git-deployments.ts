import { z } from 'zod';
import { repositoryPathSchema, websiteHostnameSchema } from './shared';

export const gitAuthTypeSchema = z.enum(['none', 'https_token', 'ssh_key']);
export type GitAuthType = z.infer<typeof gitAuthTypeSchema>;

export const gitBuildStrategySchema = z.enum(['static', 'dockerfile']);
export type GitBuildStrategy = z.infer<typeof gitBuildStrategySchema>;

export function isDisallowedGitHost(rawHost: string): boolean {
	const host = rawHost
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '');
	if (!host) return true;
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal') ||
		host.endsWith('.home.arpa')
	) {
		return true;
	}
	if (
		host === '::' ||
		host === '::1' ||
		host.startsWith('fe80:') ||
		host.startsWith('fc') ||
		host.startsWith('fd')
	) {
		return true;
	}
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
		if (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 100 && b >= 64 && b <= 127)
		) {
			return true;
		}
	}
	return false;
}

export function isValidGitRepositoryUrl(raw: string): boolean {
	if (
		raw.length < 10 ||
		raw.length > 500 ||
		raw.startsWith('-') ||
		/[\s\0\r\n]/.test(raw) ||
		raw.includes('..') ||
		raw.includes('\\')
	) {
		return false;
	}
	const lower = raw.toLowerCase();
	if (
		lower.startsWith('file://') ||
		lower.startsWith('ext::') ||
		lower.startsWith('fd::') ||
		lower.startsWith('git://') ||
		lower.startsWith('http://')
	) {
		return false;
	}

	if (lower.startsWith('https://') || lower.startsWith('ssh://')) {
		try {
			const parsed = new URL(raw);
			if (parsed.protocol === 'https:') {
				if (parsed.username || parsed.password) return false;
			} else if (parsed.protocol === 'ssh:') {
				if (
					parsed.password ||
					(parsed.username && !/^[a-zA-Z0-9._-]+$/.test(parsed.username))
				) {
					return false;
				}
			} else {
				return false;
			}
			if (parsed.search || parsed.hash) return false;
			if (isDisallowedGitHost(parsed.hostname)) return false;
			const segments = parsed.pathname.split('/').filter(Boolean);
			if (
				segments.length < 1 ||
				segments.some((s) => s === '.' || s === '..' || s.startsWith('-'))
			) {
				return false;
			}
			return true;
		} catch {
			return false;
		}
	}

	// SCP-style SSH URL: git@host:owner/repo.git
	const scp = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):([a-zA-Z0-9._/-]+)$/.exec(raw);
	if (!scp) return false;
	const [, userPart, hostPart, pathPart] = scp;
	if (!userPart || !hostPart || !pathPart) return false;
	if (hostPart.startsWith('-') || pathPart.startsWith('/') || pathPart.startsWith('-'))
		return false;
	if (isDisallowedGitHost(hostPart)) return false;
	if (!hostPart.includes('.')) return false;
	return pathPart
		.split('/')
		.every((segment) => Boolean(segment) && segment !== '.' && segment !== '..');
}

export const gitRepositoryUrlSchema = z
	.string()
	.trim()
	.min(10)
	.max(500)
	.refine(
		isValidGitRepositoryUrl,
		'Use a public HTTPS or SSH Git repository URL without embedded credentials or private/local hosts.',
	);

export const gitRefSchema = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.regex(/^[a-zA-Z0-9_./-]+$/)
	.refine(
		(v) => !v.startsWith('-') && !v.includes('..') && !v.includes('@{') && !v.endsWith('.lock'),
		'Invalid Git branch or tag reference.',
	);

export const gitCommitShaSchema = z
	.string()
	.trim()
	.regex(/^[a-f0-9]{7,64}$/, 'Use a lowercase hexadecimal commit SHA.');

export const gitCredentialCreateSchema = z
	.object({
		idempotencyKey: z.uuid(),
		name: z.string().trim().min(1).max(100),
		authType: z.enum(['https_token', 'ssh_key']),
		username: z
			.string()
			.trim()
			.min(1)
			.max(100)
			.regex(/^[a-zA-Z0-9._@-]+$/)
			.optional(),
		token: z
			.string()
			.min(4)
			.max(4096)
			.refine((v) => !/[\0\r\n]/.test(v), 'Token cannot contain control characters.')
			.optional(),
		sshPrivateKey: z
			.string()
			.min(32)
			.max(16384)
			.refine(
				(v) =>
					!v.includes('\0') &&
					(v.includes('BEGIN OPENSSH PRIVATE KEY') ||
						v.includes('BEGIN RSA PRIVATE KEY') ||
						v.includes('BEGIN EC PRIVATE KEY') ||
						v.includes('BEGIN PRIVATE KEY')),
				'Provide an OpenSSH or PEM private key.',
			)
			.optional(),
		sshKnownHosts: z
			.string()
			.max(16384)
			.refine((v) => !v.includes('\0'), 'Invalid known_hosts value.')
			.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		if (value.authType === 'https_token' && !value.token) {
			ctx.addIssue({
				code: 'custom',
				message: 'Access token is required for HTTPS token credentials.',
			});
		}
		if (value.authType === 'ssh_key' && !value.sshPrivateKey) {
			ctx.addIssue({
				code: 'custom',
				message: 'Private key is required for SSH credentials.',
			});
		}
	});
export type GitCredentialCreate = z.infer<typeof gitCredentialCreateSchema>;

export const publicGitCredentialSchema = z.object({
	id: z.uuid(),
	name: z.string(),
	authType: z.enum(['https_token', 'ssh_key']),
	username: z.string().nullable(),
	fingerprint: z.string(),
	hasKnownHosts: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PublicGitCredential = z.infer<typeof publicGitCredentialSchema>;

export const gitRuntimeConfigSchema = z
	.object({
		repositoryUrl: gitRepositoryUrlSchema,
		branch: gitRefSchema.default('main'),
		tag: gitRefSchema.optional(),
		commitSha: gitCommitShaSchema.optional(),
		credentialId: z.uuid().optional(),
		buildStrategy: gitBuildStrategySchema,
		rootDirectory: repositoryPathSchema.default('.'),
		buildImage: z
			.string()
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9./_:@-]{0,199}$/)
			.default('node:24-bookworm-slim'),
		buildCommand: z
			.string()
			.trim()
			.min(1)
			.max(2000)
			.refine((v) => !v.includes('\0') && !v.includes('\n') && !v.includes('\r'))
			.default('npm ci && npm run build'),
		outputDirectory: repositoryPathSchema.default('dist'),
		dockerfilePath: repositoryPathSchema.default('Dockerfile'),
		port: z.number().int().min(1).max(65535).default(8080),
	})
	.strict();
export type GitRuntimeConfig = z.infer<typeof gitRuntimeConfigSchema>;

export const gitEnvVarsSchema = z
	.record(
		z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'Use uppercase environment variable keys.'),
		z
			.string()
			.max(8192)
			.refine((v) => !v.includes('\0')),
	)
	.refine(
		(record) => Object.keys(record).length <= 64,
		'At most 64 environment variables allowed.',
	);

export const gitWebsiteCreateSchema = z
	.object({
		idempotencyKey: z.uuid(),
		name: z.string().trim().min(1).max(100),
		title: z.string().trim().min(1).max(160).optional(),
		description: z.string().max(500).default(''),
		serverId: z.uuid(),
		projectId: z.uuid().optional(),
		hostname: websiteHostnameSchema,
		cpuCores: z.number().min(0.1).max(16).default(1),
		memoryMib: z.number().int().min(256).max(16384).default(512),
		restartPolicy: z
			.enum(['unless-stopped', 'always', 'on-failure', 'no'])
			.default('unless-stopped'),
		git: gitRuntimeConfigSchema,
		envVars: gitEnvVarsSchema.optional(),
	})
	.strict();
export type GitWebsiteCreate = z.infer<typeof gitWebsiteCreateSchema>;

export const gitDeployTriggerSchema = z
	.object({
		idempotencyKey: z.uuid(),
		websiteId: z.uuid(),
		branch: gitRefSchema.optional(),
		tag: gitRefSchema.optional(),
		commitSha: gitCommitShaSchema.optional(),
		envVars: gitEnvVarsSchema.optional(),
	})
	.strict();
export type GitDeployTrigger = z.infer<typeof gitDeployTriggerSchema>;

export const gitDeploymentRollbackSchema = z
	.object({
		idempotencyKey: z.uuid(),
		websiteId: z.uuid(),
		deploymentId: z.uuid(),
		acknowledgeDatabaseUnchanged: z.literal(true),
	})
	.strict();
export type GitDeploymentRollback = z.infer<typeof gitDeploymentRollbackSchema>;

export const publicDeploymentRecordSchema = z.object({
	id: z.uuid(),
	websiteId: z.uuid(),
	operationId: z.uuid().nullable(),
	repositoryUrl: z.string(),
	branch: z.string(),
	tag: z.string().nullable(),
	commitSha: z.string().nullable(),
	imageTag: z.string().nullable(),
	imageDigest: z.string().nullable(),
	buildStrategy: gitBuildStrategySchema,
	buildStatus: z.string(),
	deploymentStatus: z.string(),
	actor: z.string(),
	logExcerpt: z.string().nullable(),
	rollbackOfDeploymentId: z.string().nullable(),
	isActive: z.boolean(),
	startedAt: z.string().nullable(),
	completedAt: z.string().nullable(),
	createdAt: z.string(),
});
export type PublicDeploymentRecord = z.infer<typeof publicDeploymentRecordSchema>;
