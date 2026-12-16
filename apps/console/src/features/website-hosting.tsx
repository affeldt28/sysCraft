import {
	builtInPhpVersions,
	defaultPhpVersion,
	type WebsiteCommand,
	type WebsiteRuntime,
	websiteObservationSchema,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { HostingTools } from '@/components/hosting-tools';
import { Badge, Card, DataTable, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import {
	ArrowLeft,
	ArrowRight,
	Check,
	ChevronDown,
	RefreshCw,
	Server as ServerIcon,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { getDatabaseInstances } from '@/lib/databases.functions';
import {
	getInfrastructure,
	getLiveContainer,
	getPreferences,
} from '@/lib/infrastructure.functions';
import { useRuntime } from '@/lib/live-context';
import { getProjects } from '@/lib/projects.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import {
	generateDefaultHostname,
	generateNginxSiteIdentity,
	generateWordPressPassword,
	generateWordPressSiteIdentity,
	generateWordPressUsername,
} from '@/lib/website-defaults';
import {
	addWebsite,
	getWebsite,
	getWebsiteRouting,
	getWebsites,
	inspectWebsiteDns,
	inspectWebsiteTls,
	mutateWebsite,
} from '@/lib/websites.functions';
import { DeploymentProjectPicker } from './deployment-project-picker';
import { DockerLogs } from './docker-logs';
import { OperationPanel } from './docker-management';
import { CreateGithubWebsite } from './github';
import { PhpOverrideMark } from './php-management';
import { WebsiteSecurity } from './website-security';

const defaults: WebsiteRuntime = {
	type: 'wordpress',
	version_policy: 'stable',
	php: {
		version: defaultPhpVersion,
		memory_mib: 128,
		upload_mib: 64,
		execution_seconds: 60,
		opcache: true,
	},
	cpu_cores: 1,
	memory_mib: 512,
	restart_policy: 'unless-stopped',
};
const inputClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';
function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
	return (
		<label className="block space-y-2 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}
function RuntimeFields({
	value,
	onChange,
	onPhpVersionChange,
	phpOverrideLabel,
	versions,
}: {
	versions?: readonly string[];
	phpOverrideLabel?: string;
	value: WebsiteRuntime;
	onPhpVersionChange?: (version: WebsiteRuntime['php']['version']) => void;
	onChange: (value: WebsiteRuntime) => void;
}) {
	return (
		<div className="grid sm:grid-cols-2 gap-4">
			<Field
				label={
					<span className="inline-flex items-center gap-2">
						PHP version
						{phpOverrideLabel && <PhpOverrideMark label={phpOverrideLabel} />}
					</span>
				}
			>
				<SearchableSelect
					aria-label="PHP version"
					value={value.php.version}
					onChange={(e) => {
						const version = e.target.value as WebsiteRuntime['php']['version'];
						onPhpVersionChange?.(version);
						onChange({ ...value, php: { ...value.php, version } });
					}}
				>
					{[...new Set([...(versions ?? builtInPhpVersions), value.php.version])].map(
						(version) => (
							<option key={version} value={version}>
								PHP {version}
							</option>
						),
					)}
				</SearchableSelect>
			</Field>
			{(
				[
					{ key: 'memory_mib', label: 'Container memory (MiB)', min: 256, max: 16384 },
					{ key: 'cpu_cores', label: 'CPU cores', min: 0.1, max: 16 },
				] as const
			).map((f) => (
				<Field key={f.key} label={f.label}>
					<Input
						className={inputClass}
						type="number"
						step={f.key === 'cpu_cores' ? 0.1 : 1}
						min={f.min}
						max={f.max}
						required
						value={value[f.key]}
						onChange={(e) => onChange({ ...value, [f.key]: Number(e.target.value) })}
					/>
				</Field>
			))}
			{(
				[
					{ key: 'memory_mib', label: 'PHP memory (MiB)', min: 32, max: 2048 },
					{ key: 'upload_mib', label: 'Upload limit (MiB)', min: 2, max: 512 },
					{
						key: 'execution_seconds',
						label: 'Execution timeout (seconds)',
						min: 30,
						max: 300,
					},
				] as const
			).map((f) => (
				<Field key={f.key} label={f.label}>
					<Input
						className={inputClass}
						type="number"
						min={f.min}
						max={f.max}
						required
						value={value.php[f.key]}
						onChange={(e) =>
							onChange({
								...value,
								php: { ...value.php, [f.key]: Number(e.target.value) },
							})
						}
					/>
				</Field>
			))}
			<Field label="Restart policy">
				<SearchableSelect
					value={value.restart_policy}
					onChange={(e) =>
						onChange({
							...value,
							restart_policy: e.target.value as WebsiteRuntime['restart_policy'],
						})
					}
				>
					{['unless-stopped', 'always', 'on-failure', 'no'].map((v) => (
						<option key={v} value={v}>
							{v}
						</option>
					))}
				</SearchableSelect>
			</Field>
			<label className="text-sm">
				<Input
					type="checkbox"
					checked={value.php.opcache}
					onChange={(e) =>
						onChange({ ...value, php: { ...value.php, opcache: e.target.checked } })
					}
				/>{' '}
				Enable OPcache
			</label>
		</div>
	);
}
function WebsiteUsage({
	serverId,
	containerId,
	metric,
}: {
	serverId: string;
	containerId?: string | null;
	metric?: 'cpu' | 'memory';
}) {
	const query = useQuery({
		queryKey: ['website-usage', serverId, containerId],
		enabled: !!containerId,
		queryFn: async () =>
			unwrap(await getLiveContainer({ data: { serverId, id: containerId! } })),
		refetchInterval: 15000,
	});
	const stats = query.data?.stats;
	if (query.error) return <span title={query.error.message}>Unavailable</span>;
	const cpu = stats?.cpu_percent == null ? 'Unavailable' : `${stats.cpu_percent.toFixed(1)}%`;
	const memory =
		stats?.memory_used_bytes == null
			? 'Unavailable'
			: `${(stats.memory_used_bytes / 1024 / 1024).toFixed(1)} MiB`;
	return metric === 'cpu' ? (
		<span>{cpu}</span>
	) : metric === 'memory' ? (
		<span>{memory}</span>
	) : (
		<Card title="Resource usage">
			<p>CPU: {cpu}</p>
			<p>Memory: {memory}</p>
			<p className="text-xs text-muted-foreground">
				Measured from the website runtime. Refreshes every 15 seconds.
			</p>
		</Card>
	);
}
export function HostedWebsites() {
	const navigate = useNavigate(),
		cache = useQueryClient();
	const [statusFilter, setStatusFilter] = useState('all');
	const action = useMutation({
		mutationFn: async (value: { id: string; command: 'start' | 'stop' | 'restart' }) =>
			unwrap(
				await mutateWebsite({
					data: {
						...value,
						idempotencyKey: crypto.randomUUID(),
						purgeData: false,
						purgeDatabase: false,
						acknowledgeNoBackup: false,
					},
				}),
			),
		onSuccess: () => cache.invalidateQueries({ queryKey: ['websites'] }),
	});
	const query = useQuery({
		queryKey: ['websites'],
		queryFn: async () => unwrap(await getWebsites()),
		refetchInterval: 5000,
	});
	return (
		<>
			<PageHeader
				title="Websites & Domains"
				description="WordPress and GitHub deployments on your connected servers."
				children={
					<NavLink
						href="/websites/new"
						className="inline-flex min-h-9 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
					>
						Create website
					</NavLink>
				}
			/>
			{query.isPending && <p role="status">Loading websites…</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{action.error && <p role="alert">{action.error.message}</p>}
			<DataTable
				rows={(query.data ?? []).filter(
					(r) => statusFilter === 'all' || r.observedState === statusFilter,
				)}
				filter={
					<SearchableSelect
						aria-label="Filter website status"
						value={statusFilter}
						onChange={(e) => setStatusFilter(e.target.value)}
					>
						{[
							'all',
							'running',
							'stopped',
							'provisioning',
							'missing',
							'deleted',
							'unhealthy',
							'unavailable',
						].map((v) => (
							<option value={v} key={v}>
								{v === 'all' ? 'All statuses' : v}
							</option>
						))}
					</SearchableSelect>
				}
				actions={(row) => [
					...(['start', 'stop', 'restart'] as const).map((command) => ({
						label: command,
						disabled:
							action.isPending ||
							['Pending', 'Running'].includes(row.provisioningStatus) ||
							row.observedState === 'deleted',
						onClick: () => action.mutate({ id: row.id, command }),
					})),
					{
						label: 'Delete website',
						danger: true,
						onClick: () =>
							void navigate({
								to: '/websites/$websiteId/settings',
								params: { websiteId: row.id },
							}),
					},
				]}
				searchLabel="Search websites"
				columns={[
					{
						key: 'name',
						label: 'Website',
						value: (r) => r.name,
						render: (r) => <NavLink href={`/websites/${r.id}`}>{r.name}</NavLink>,
					},
					{ key: 'domain', label: 'Domain', value: (r) => r.primaryDomain },
					{
						key: 'runtime',
						label: 'Runtime',
						value: (r) =>
							r.runtime.type === 'wordpress'
								? `WordPress / PHP ${r.runtime.php.version}`
								: r.runtime.type === 'github-static'
									? 'GitHub · Static'
									: 'GitHub · Compose',
					},
					{ key: 'server', label: 'Server', value: (r) => r.serverId },
					{
						key: 'status',
						label: 'Status',
						value: (r) =>
							r.provisioningStatus === 'Succeeded'
								? r.observedState
								: r.provisioningStatus,
						render: (r) => (
							<Badge
								status={
									r.provisioningStatus === 'Succeeded'
										? r.observedState
										: r.provisioningStatus
								}
							/>
						),
					},

					{
						key: 'cpu',
						label: 'CPU',
						value: () => '',
						render: (r) => (
							<WebsiteUsage
								serverId={r.serverId}
								containerId={r.observation?.container_id}
								metric="cpu"
							/>
						),
					},
					{
						key: 'memory',
						label: 'Memory',
						value: () => '',
						render: (r) => (
							<WebsiteUsage
								serverId={r.serverId}
								containerId={r.observation?.container_id}
								metric="memory"
							/>
						),
					},
					{
						key: 'created',
						label: 'Created',
						value: (r) => r.createdAt,
						render: (r) => new Date(r.createdAt).toLocaleDateString(),
					},
				]}
				empty="No websites yet. Create a WordPress or GitHub website."
			/>
		</>
	);
}
export {
	generateDefaultHostname,
	generateNginxSiteIdentity,
	generateWordPressPassword,
	generateWordPressSiteIdentity,
	generateWordPressUsername,
	selectDefaultServerId,
};

type WebsiteOptionId =
	| 'default-nginx'
	| 'wordpress'
	| 'github-static'
	| 'github-compose'
	| 'git-repo';

const websiteCreationPaths = {
	'default-nginx': '/websites/new/nginx',
	wordpress: '/websites/new/wordpress',
	'github-static': '/websites/new/github-static',
	'github-compose': '/websites/new/github-compose',
	'git-repo': '/websites/new/deployments',
} as const satisfies Record<WebsiteOptionId, string>;

function PasswordVisibilityIcon({ visible }: { visible: boolean }) {
	if (visible) {
		return (
			<svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden="true">
				<path
					d="M3 3l18 18M10.58 10.58A2 2 0 0 0 13.42 13.42M9.88 5.09A9.77 9.77 0 0 1 12 4.88c5 0 9.27 3.11 10.75 7.12a10.6 10.6 0 0 1-4.12 5.18M6.61 6.61A10.73 10.73 0 0 0 1.25 12c1.48 4.01 5.75 7.12 10.75 7.12 1.84 0 3.57-.42 5.09-1.15"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</svg>
		);
	}
	return (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden="true">
			<path
				d="M1.25 12C2.73 7.99 7 4.88 12 4.88S21.27 7.99 22.75 12C21.27 16.01 17 19.12 12 19.12S2.73 16.01 1.25 12Z"
				stroke="currentColor"
				strokeWidth="1.75"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.75" />
		</svg>
	);
}

function ClipboardCopyIcon() {
	return (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden="true">
			<rect
				x="9"
				y="9"
				width="11"
				height="11"
				rx="2"
				stroke="currentColor"
				strokeWidth="1.75"
			/>
			<path
				d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"
				stroke="currentColor"
				strokeWidth="1.75"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function WebsiteOptionArt({ id }: { id: WebsiteOptionId }) {
	if (id === 'default-nginx') {
		return (
			<div
				aria-hidden="true"
				className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-foreground"
			>
				<svg viewBox="0 0 24 24" className="size-6" fill="none">
					<circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.75" />
					<path
						d="M8.5 16V8l7 8V8"
						stroke="currentColor"
						strokeWidth="1.75"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</div>
		);
	}
	if (id === 'wordpress') {
		return (
			<div
				aria-hidden="true"
				className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-accent text-accent-foreground"
			>
				<svg viewBox="0 0 24 24" className="size-6" fill="none">
					<circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.75" />
					<path
						d="M6.4 8.7 9.2 16l2.4-6.4L14 16l2.8-7.3"
						stroke="currentColor"
						strokeWidth="1.75"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</div>
		);
	}
	if (id === 'github-static') {
		return (
			<div
				aria-hidden="true"
				className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-info/25 bg-info-surface text-info"
			>
				<svg viewBox="0 0 24 24" className="size-6" fill="none">
					<rect
						x="3.5"
						y="4.5"
						width="17"
						height="15"
						rx="2.5"
						stroke="currentColor"
						strokeWidth="1.75"
					/>
					<path d="M3.5 9h17" stroke="currentColor" strokeWidth="1.5" />
					<path
						d="m9.5 12.5-2 2 2 2M14.5 12.5l2 2-2 2M12.5 12l-1 5"
						stroke="currentColor"
						strokeWidth="1.6"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</div>
		);
	}
	if (id === 'github-compose') {
		return (
			<div
				aria-hidden="true"
				className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-chart-3/30 bg-chart-3/10 text-chart-3"
			>
				<svg viewBox="0 0 24 24" className="size-6" fill="none">
					<rect
						x="4"
						y="10"
						width="7"
						height="5"
						rx="1"
						stroke="currentColor"
						strokeWidth="1.6"
					/>
					<rect
						x="13"
						y="10"
						width="7"
						height="5"
						rx="1"
						stroke="currentColor"
						strokeWidth="1.6"
					/>
					<rect
						x="8.5"
						y="4"
						width="7"
						height="5"
						rx="1"
						stroke="currentColor"
						strokeWidth="1.6"
					/>
					<path
						d="M3.5 18.5h17"
						stroke="currentColor"
						strokeWidth="1.75"
						strokeLinecap="round"
					/>
				</svg>
			</div>
		);
	}
	return (
		<div
			aria-hidden="true"
			className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-success/25 bg-success-surface text-success"
		>
			<svg viewBox="0 0 24 24" className="size-6" fill="none">
				<circle cx="7" cy="6.5" r="2.25" stroke="currentColor" strokeWidth="1.75" />
				<circle cx="7" cy="17.5" r="2.25" stroke="currentColor" strokeWidth="1.75" />
				<circle cx="17" cy="9.5" r="2.25" stroke="currentColor" strokeWidth="1.75" />
				<path
					d="M7 8.75v6.5M17 11.75c0 2.75-2.5 4-6.5 4H9.25"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
				/>
			</svg>
		</div>
	);
}

const WEBSITE_CREATION_OPTIONS: ReadonlyArray<{
	id: WebsiteOptionId;
	title: string;
	badge: string;
	recommended?: boolean;
	tags: ReadonlyArray<string>;
	cta: string;
	description: string;
}> = [
	{
		id: 'wordpress',
		title: 'WordPress',
		badge: 'Recommended',
		recommended: true,
		tags: ['PHP', 'MariaDB', 'Staging'],
		cta: 'Configure WordPress site',
		description:
			'Managed WordPress with persistent storage, isolated database credentials, and one-click staging.',
	},
	{
		id: 'default-nginx',
		title: 'Default Nginx site',
		badge: 'Default web',
		tags: ['Nginx 1.27', 'Static HTML', 'File Manager'],
		cta: 'Configure Nginx site',
		description:
			'Lightweight Nginx welcome container with persistent web root and built-in File Manager access.',
	},
	{
		id: 'github-static',
		title: 'GitHub · Static build',
		badge: 'Static site',
		tags: ['Build & serve', 'Auto-deploy'],
		cta: 'Connect GitHub repo',
		description:
			'Build and serve static frontend assets automatically from a connected GitHub repository.',
	},
	{
		id: 'github-compose',
		title: 'GitHub · Docker Compose',
		badge: 'Containers',
		tags: ['Docker Compose', 'Multi-service'],
		cta: 'Configure Compose stack',
		description:
			'Run a multi-service Docker Compose workload from a connected GitHub repository.',
	},
	{
		id: 'git-repo',
		title: 'Git Repository',
		badge: 'HTTPS / SSH',
		tags: ['Static / Dockerfile', 'Rollback'],
		cta: 'Open Git deployments',
		description:
			'Deploy a static build or Dockerfile from any public or private Git repository with revision rollback.',
	},
];

export function CreateHostedWebsite({
	initialType,
	initialProjectId,
}: {
	initialType?: 'default-nginx' | 'wordpress' | 'github-static' | 'github-compose';
	initialProjectId?: string;
} = {}) {
	const activeType = initialType ?? null;
	const navigate = useNavigate(),
		cache = useQueryClient();
	const { user } = useRuntime();
	const [ready, setReady] = useState(false);
	const serverTouched = useRef(false);
	const databaseTouched = useRef(false);
	const identityTouched = useRef(false);
	const hostnameTouched = useRef(false);
	const lastIdentityType = useRef<string | null>(null);
	const [showPassword, setShowPassword] = useState(false);
	const [copiedPassword, setCopiedPassword] = useState(false);
	const [showAlias, setShowAlias] = useState(false);
	const [showResources, setShowResources] = useState(false);
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const preferencesQuery = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const dbInstances = useQuery({
		queryKey: ['database-instances'],
		queryFn: async () => unwrap(await getDatabaseInstances()),
	});
	const projectsQuery = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
	});
	const servers = hosts.data?.servers ?? [];
	const defaultServerId = useMemo(() => selectDefaultServerId(servers), [servers]);
	const [runtimeDraft, setRuntime] = useState<WebsiteRuntime>(defaults);
	const [phpOverride, setPhpOverride] = useState<WebsiteRuntime['php']['version']>();
	const [values, setValues] = useState(() => ({
			name: '',
			title: '',
			description: '',
			serverId: '',
			projectId: initialProjectId ?? '',
			databaseInstanceId: '',
			hostname: '',
			developmentHostname: '',
			adminUsername: '',
			adminEmail: user?.email ?? '',
			adminPassword: '',
			language: 'en_US',
		})),
		[key] = useState(() => crypto.randomUUID());
	const effectiveServerId = serverTouched.current
		? values.serverId
		: values.serverId || defaultServerId;
	const selectedServer = servers.find(({ server }) => server.id === effectiveServerId) ?? null;
	const serverMariaDbInstances = useMemo(
		() =>
			(dbInstances.data ?? []).filter(
				(inst) =>
					inst.engine === 'mariadb' &&
					inst.purpose === 'hosting' &&
					inst.serverId === effectiveServerId,
			),
		[dbInstances.data, effectiveServerId],
	);
	const defaultDatabaseInstanceId = useMemo(
		() =>
			serverMariaDbInstances.find((inst) => inst.observedState === 'ready')?.id ??
			serverMariaDbInstances[0]?.id ??
			'',
		[serverMariaDbInstances],
	);
	const touchedDbValid =
		databaseTouched.current &&
		serverMariaDbInstances.some((inst) => inst.id === values.databaseInstanceId);
	const effectiveDatabaseInstanceId = touchedDbValid
		? values.databaseInstanceId
		: defaultDatabaseInstanceId;
	const selectedDatabaseInstance =
		serverMariaDbInstances.find((inst) => inst.id === effectiveDatabaseInstanceId) ?? null;
	const selectedProject =
		(projectsQuery.data ?? []).find((proj) => proj.id === values.projectId) ?? null;
	const inheritedPhpVersion =
		selectedProject?.defaultPhpVersion ??
		preferencesQuery.data?.defaultPhpVersion ??
		defaultPhpVersion;
	const runtime = {
		...runtimeDraft,
		php: {
			...runtimeDraft.php,
			version: phpOverride ?? inheritedPhpVersion,
		},
	};
	const waitingForPhpDefaults =
		!phpOverride &&
		(preferencesQuery.isPending || (Boolean(values.projectId) && projectsQuery.isPending));
	const defaultDomain = preferencesQuery.data?.defaultDomain?.trim() ?? '';
	useEffect(() => {
		setReady(true);
		const username = generateWordPressUsername();
		const password = generateWordPressPassword();
		setValues((prev) => ({
			...prev,
			adminUsername: prev.adminUsername || username,
			adminPassword: prev.adminPassword || password,
		}));
	}, []);
	useEffect(() => {
		if (!ready || (activeType !== 'wordpress' && activeType !== 'default-nginx')) return;
		if (!identityTouched.current && lastIdentityType.current !== activeType) {
			lastIdentityType.current = activeType;
			const identity =
				activeType === 'default-nginx'
					? generateNginxSiteIdentity()
					: generateWordPressSiteIdentity();
			setValues((prev) => ({
				...prev,
				name: identity.name,
				title: identity.title,
			}));
		}
	}, [ready, activeType]);
	useEffect(() => {
		if (!ready || !defaultDomain) return;
		if (activeType !== 'wordpress' && activeType !== 'default-nginx') return;
		if (!hostnameTouched.current && !values.hostname) {
			setValues((prev) =>
				prev.hostname
					? prev
					: { ...prev, hostname: generateDefaultHostname(defaultDomain) },
			);
		}
	}, [ready, activeType, defaultDomain, values.hostname]);
	useEffect(() => {
		if (!user?.email) return;
		setValues((prev) => (prev.adminEmail ? prev : { ...prev, adminEmail: user.email }));
	}, [user?.email]);
	const create = useMutation({
		mutationFn: async () => {
			if (activeType === 'default-nginx') {
				return unwrap(
					await addWebsite({
						data: {
							idempotencyKey: key,
							name: values.name,
							title: values.title,
							description: values.description,
							serverId: effectiveServerId,
							...(values.projectId ? { projectId: values.projectId } : {}),
							hostname: values.hostname,
							developmentHostname: values.developmentHostname || undefined,
							language: 'en_US',
							runtime: {
								...defaults,
								type: 'default-nginx',
								cpu_cores: runtime.cpu_cores,
								memory_mib: Math.max(256, runtime.memory_mib),
								restart_policy: runtime.restart_policy,
							},
						},
					}),
				);
			}
			const { databaseInstanceId: _ignoredDb, projectId: _ignoredProj, ...rest } = values;
			return unwrap(
				await addWebsite({
					data: {
						...rest,
						serverId: effectiveServerId,
						...(values.projectId ? { projectId: values.projectId } : {}),
						...(effectiveDatabaseInstanceId
							? { databaseInstanceId: effectiveDatabaseInstanceId }
							: {}),
						language: values.language as 'en_US',
						developmentHostname: values.developmentHostname || undefined,
						runtime,
						idempotencyKey: key,
					},
				}),
			);
		},
		onSuccess: async (site) => {
			setValues((v) => ({ ...v, adminPassword: '' }));
			await Promise.all([
				cache.invalidateQueries({ queryKey: ['websites'] }),
				cache.invalidateQueries({ queryKey: ['projects'] }),
			]);
			await navigate({ to: '/websites/$websiteId', params: { websiteId: site.id } });
		},
	});
	const text = (
		name: keyof typeof values,
		label: string,
		type = 'text',
		required = true,
		placeholder?: string,
		extraClassName?: string,
	) => (
		<Field label={label}>
			<Input
				className={`${inputClass}${extraClassName ? ` ${extraClassName}` : ''}`}
				type={type}
				required={required}
				placeholder={placeholder}
				maxLength={name === 'adminPassword' ? 128 : undefined}
				minLength={name === 'adminPassword' ? 16 : undefined}
				autoComplete={name === 'adminPassword' ? 'new-password' : undefined}
				value={values[name]}
				onChange={(e) => {
					const nextValue = e.target.value;
					if (name === 'name' || name === 'title') identityTouched.current = true;
					if (name === 'hostname') hostnameTouched.current = true;
					if (name === 'adminPassword') setCopiedPassword(false);
					setValues((prev) => ({ ...prev, [name]: nextValue }));
				}}
			/>
		</Field>
	);
	const allWebsiteTypes = () =>
		void navigate({
			to: '/websites/new',
			search: values.projectId ? { projectId: values.projectId } : {},
		});
	if (activeType === 'github-static' || activeType === 'github-compose')
		return (
			<CreateGithubWebsite
				type={activeType}
				defaults={defaults}
				projectId={values.projectId || undefined}
				onBack={(projectId) =>
					void navigate({ to: '/websites/new', search: projectId ? { projectId } : {} })
				}
			/>
		);
	if (activeType === null) {
		return (
			<>
				<PageHeader
					title="Add a website"
					description={
						selectedProject
							? `Choose a service to deploy into project "${selectedProject.name}".`
							: 'Choose how you want to create and deploy your new website.'
					}
				>
					{values.projectId && (
						<NavLink href={`/projects/${values.projectId}`}>
							<Button type="button" variant="outline">
								<ArrowLeft size={14} aria-hidden="true" />
								Back to project
							</Button>
						</NavLink>
					)}
				</PageHeader>
				<div className="grid gap-5 md:grid-cols-2">
					{WEBSITE_CREATION_OPTIONS.map((option) => (
						<Link
							key={option.id}
							to={websiteCreationPaths[option.id]}
							search={values.projectId ? { projectId: values.projectId } : {}}
							className={`group flex h-full cursor-pointer flex-col justify-between rounded-lg border bg-card p-5 text-left hover:border-primary/60 hover:bg-muted/30 hover:shadow-soft ${
								option.recommended ? 'border-primary/35' : 'border-border'
							}`}
						>
							<div className="space-y-4">
								<div className="flex items-start justify-between gap-3">
									<WebsiteOptionArt id={option.id} />
									<span
										className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
											option.recommended
												? 'border border-primary/25 bg-accent text-accent-foreground'
												: 'border border-border bg-muted text-muted-foreground'
										}`}
									>
										{option.badge}
									</span>
								</div>
								<div className="space-y-1.5">
									<h2 className="font-heading text-base font-semibold text-foreground">
										{option.title}
									</h2>
									<p className="text-sm leading-relaxed text-muted-foreground">
										{option.description}
									</p>
								</div>
								<div className="flex flex-wrap gap-1.5">
									{option.tags.map((tag) => (
										<span
											key={tag}
											className="inline-flex items-center rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
										>
											{tag}
										</span>
									))}
								</div>
							</div>
							<div className="mt-5 flex items-center justify-between border-t border-border pt-3.5 text-xs font-medium text-accent-text">
								<span>{option.cta}</span>
								<ArrowRight
									size={14}
									aria-hidden="true"
									className="transition-transform group-hover:translate-x-0.5"
								/>
							</div>
						</Link>
					))}
				</div>
			</>
		);
	}
	if (activeType === 'default-nginx') {
		return (
			<>
				<PageHeader
					title="Create Nginx website"
					description="Deploy an isolated Nginx web root with its own welcome page and File Manager access."
				>
					<Button
						type="button"
						variant="outline"
						onClick={allWebsiteTypes}
						disabled={create.isPending}
					>
						<ArrowLeft size={14} aria-hidden="true" />
						All website types
					</Button>
				</PageHeader>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						create.mutate();
					}}
				>
					<fieldset disabled={!ready || create.isPending}>
						<div className="grid items-start gap-6 lg:grid-cols-12">
							<div className="space-y-5 lg:col-span-8">
								<Card
									title="Domain & hosting"
									description="Assign the domain and target server where Nginx will serve files."
								>
									<div className="space-y-4">
										<div className="space-y-2">
											{text(
												'hostname',
												'Primary hostname',
												'text',
												true,
												defaultDomain
													? `subdomain.${defaultDomain}`
													: 'example.com or site.localhost',
											)}
											{defaultDomain ? (
												<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
													<span>Default domain: {defaultDomain}</span>
													<button
														type="button"
														onClick={() => {
															hostnameTouched.current = false;
															setValues((prev) => ({
																...prev,
																hostname:
																	generateDefaultHostname(
																		defaultDomain,
																	),
															}));
														}}
														className="cursor-pointer rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground transition-colors hover:border-primary/50 hover:bg-muted"
													>
														New subdomain
													</button>
												</div>
											) : (
												!values.hostname &&
												values.name && (
													<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
														<span>Quick local domain:</span>
														<button
															type="button"
															onClick={() => {
																hostnameTouched.current = true;
																setValues((prev) => ({
																	...prev,
																	hostname: `${prev.name}.localhost`,
																}));
															}}
															className="cursor-pointer rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground transition-colors hover:border-primary/50 hover:bg-muted"
														>
															Use {values.name}.localhost
														</button>
													</div>
												)
											)}
										</div>
										<div className="grid gap-4 sm:grid-cols-2">
											<Field label="Server">
												<SearchableSelect
													aria-label="Server"
													value={effectiveServerId}
													required
													onChange={(e) => {
														serverTouched.current = true;
														setValues((prev) => ({
															...prev,
															serverId: e.target.value,
														}));
													}}
												>
													<option value="">Choose server</option>
													{servers.map(({ server }) => (
														<option key={server.id} value={server.id}>
															{server.name}
														</option>
													))}
												</SearchableSelect>
											</Field>
											<DeploymentProjectPicker
												value={values.projectId}
												serverId={effectiveServerId}
												onChange={(projectId) =>
													setValues((prev) => ({ ...prev, projectId }))
												}
											/>
										</div>
									</div>
								</Card>
								<Card
									title="Website details"
									description="Display name and internal slug for managing this site."
								>
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text('name', 'Website name')}
											<Button
												type="button"
												variant="ghost"
												onClick={() => {
													const identity = generateNginxSiteIdentity();
													identityTouched.current = true;
													setValues((prev) => ({
														...prev,
														name: identity.name,
														title: identity.title,
													}));
												}}
												className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground"
											>
												<RefreshCw size={12} aria-hidden="true" />
												Regenerate name &amp; title
											</Button>
										</div>
										{text('title', 'Site title')}
									</div>
								</Card>
							</div>
							<div className="lg:col-span-4 lg:sticky lg:top-6">
								<Card>
									<div className="space-y-4">
										<div className="flex items-center gap-3 border-b border-border pb-3">
											<WebsiteOptionArt id="default-nginx" />
											<div>
												<h2 className="font-heading text-base font-semibold">
													Provisioning summary
												</h2>
												<p className="text-xs text-muted-foreground">
													Ready to deploy Nginx container
												</p>
											</div>
										</div>
										<dl className="divide-y divide-border text-xs">
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">Domain</dt>
												<dd className="min-w-0 truncate font-mono font-medium text-foreground">
													{values.hostname || 'Not set yet'}
												</dd>
											</div>
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">Server</dt>
												<dd className="truncate font-medium text-foreground">
													{selectedServer
														? selectedServer.server.name
														: 'Choose a server'}
												</dd>
											</div>
											{selectedProject && (
												<div className="flex items-center justify-between gap-3 py-2">
													<dt className="text-muted-foreground">
														Project
													</dt>
													<dd className="truncate text-foreground">
														{selectedProject.name}
													</dd>
												</div>
											)}
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">Runtime</dt>
												<dd className="text-foreground">
													Nginx 1.27 Alpine
												</dd>
											</div>
										</dl>
										{create.error && (
											<p
												role="alert"
												className="rounded-md border border-destructive/25 bg-danger-surface px-3 py-2 text-xs text-destructive"
											>
												{create.error.message}
											</p>
										)}
										<Button type="submit" className="w-full">
											{create.isPending
												? 'Queuing website…'
												: 'Provision Nginx site'}
										</Button>
									</div>
								</Card>
							</div>
						</div>
					</fieldset>
				</form>
			</>
		);
	}
	const passwordLength = values.adminPassword.length;
	const passwordStrong = passwordLength >= 16;
	return (
		<>
			<PageHeader
				title="Create WordPress website"
				description="Configure your domain, server placement, and WordPress administrator credentials in one place."
			>
				<Button
					type="button"
					variant="outline"
					onClick={allWebsiteTypes}
					disabled={create.isPending}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					All website types
				</Button>
			</PageHeader>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!waitingForPhpDefaults) create.mutate();
				}}
			>
				<fieldset disabled={!ready || create.isPending}>
					<div className="grid items-start gap-6 lg:grid-cols-12">
						<div className="space-y-5 lg:col-span-8">
							<Card
								title="Domain & hosting"
								description="Choose the primary domain and target server where WordPress will run."
							>
								<div className="space-y-4">
									<div className="space-y-2">
										{text(
											'hostname',
											'Primary hostname',
											'text',
											true,
											defaultDomain
												? `subdomain.${defaultDomain}`
												: 'example.com or mysite.localhost',
										)}
										{defaultDomain ? (
											<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
												<span>Default domain: {defaultDomain}</span>
												<button
													type="button"
													onClick={() => {
														hostnameTouched.current = false;
														setValues((prev) => ({
															...prev,
															hostname:
																generateDefaultHostname(
																	defaultDomain,
																),
														}));
													}}
													className="cursor-pointer rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground transition-colors hover:border-primary/50 hover:bg-muted"
												>
													New subdomain
												</button>
											</div>
										) : (
											!values.hostname &&
											values.name && (
												<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
													<span>Quick local domain:</span>
													<button
														type="button"
														onClick={() => {
															hostnameTouched.current = true;
															setValues((prev) => ({
																...prev,
																hostname: `${prev.name}.localhost`,
															}));
														}}
														className="cursor-pointer rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground transition-colors hover:border-primary/50 hover:bg-muted"
													>
														Use {values.name}.localhost
													</button>
												</div>
											)
										)}
									</div>

									<div className="space-y-2">
										<Field label="Server">
											<SearchableSelect
												aria-label="Server"
												value={effectiveServerId}
												required
												onChange={(e) => {
													serverTouched.current = true;
													setValues((prev) => ({
														...prev,
														serverId: e.target.value,
													}));
												}}
											>
												<option value="">
													{hosts.isLoading && !hosts.data
														? 'Loading servers…'
														: 'Choose server'}
												</option>
												{servers.map(({ server }) => (
													<option key={server.id} value={server.id}>
														{server.name}
													</option>
												))}
											</SearchableSelect>
										</Field>
										{selectedServer && (
											<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
												<ServerIcon size={13} aria-hidden="true" />
												<span className="font-mono text-foreground">
													{selectedServer.server.hostname}
												</span>
												{selectedServer.server.isLocal && (
													<span className="inline-flex items-center rounded-full border border-primary/20 bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">
														Local
													</span>
												)}
												<Badge status={selectedServer.server.status} />
											</div>
										)}
										{hosts.error && (
											<p role="alert" className="text-xs text-destructive">
												{hosts.error.message}
											</p>
										)}
									</div>

									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											<Field label="Database instance">
												<SearchableSelect
													aria-label="Database instance"
													value={effectiveDatabaseInstanceId}
													onChange={(e) => {
														databaseTouched.current = true;
														setValues((prev) => ({
															...prev,
															databaseInstanceId: e.target.value,
														}));
													}}
												>
													<option value="">
														{dbInstances.isLoading && !dbInstances.data
															? 'Loading MariaDB instances…'
															: serverMariaDbInstances.length
																? 'Select MariaDB instance'
																: 'No MariaDB instance on this server'}
													</option>
													{serverMariaDbInstances.map((inst) => (
														<option key={inst.id} value={inst.id}>
															{inst.name} · MariaDB {inst.version} (
															{inst.observedState})
														</option>
													))}
												</SearchableSelect>
											</Field>
											{!dbInstances.isLoading &&
												serverMariaDbInstances.length === 0 && (
													<p className="text-xs text-muted-foreground">
														WordPress requires a ready MariaDB instance
														on the target server.{' '}
														<NavLink
															href="/databases/instances/new"
															className="text-accent-text underline"
														>
															Deploy MariaDB instance
														</NavLink>
													</p>
												)}
										</div>
										<DeploymentProjectPicker
											value={values.projectId}
											serverId={effectiveServerId}
											onChange={(projectId) =>
												setValues((prev) => ({ ...prev, projectId }))
											}
										/>
									</div>

									<div className="space-y-3 border-t border-border pt-3">
										<Button
											type="button"
											variant="ghost"
											onClick={() => setShowAlias((prev) => !prev)}
											aria-expanded={
												showAlias || Boolean(values.developmentHostname)
											}
											className="h-auto px-0 py-1 text-xs text-accent-text hover:bg-transparent hover:underline"
										>
											{showAlias || values.developmentHostname
												? 'Hide development alias'
												: '+ Add development alias'}
										</Button>
										{(showAlias || Boolean(values.developmentHostname)) &&
											text(
												'developmentHostname',
												'Additional development hostname',
												'text',
												false,
												'dev.mysite.localhost',
											)}
										<p className="text-xs text-muted-foreground">
											HTTP uses port 8080 by default for local `.localhost`
											testing; point DNS records to your server before adding
											public domains.
										</p>
									</div>
								</div>
							</Card>

							<Card
								title="Website details"
								description="Display identity, internal resource slug, and WordPress locale."
							>
								<div className="space-y-4">
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text('name', 'Website name')}
											<Button
												type="button"
												variant="ghost"
												onClick={() => {
													const identity =
														generateWordPressSiteIdentity();
													setValues((prev) => ({
														...prev,
														name: identity.name,
														title: identity.title,
													}));
												}}
												className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground"
											>
												<RefreshCw size={12} aria-hidden="true" />
												Regenerate name &amp; title
											</Button>
										</div>
										{text('title', 'Site title')}
									</div>
									<div className="grid gap-4 sm:grid-cols-2">
										<Field label="Site language">
											<SearchableSelect
												aria-label="Site language"
												value={values.language}
												onChange={(e) => {
													const nextLang = e.target.value;
													setValues((prev) => ({
														...prev,
														language: nextLang,
													}));
												}}
											>
												{[
													['en_US', 'English'],
													['de_DE', 'Deutsch'],
													['fr_FR', 'Français'],
													['es_ES', 'Español'],
													['it_IT', 'Italiano'],
													['nl_NL', 'Nederlands'],
												].map(([code, label]) => (
													<option key={code} value={code}>
														{label}
													</option>
												))}
											</SearchableSelect>
										</Field>
										{text(
											'description',
											'Description',
											'text',
											false,
											'Optional site notes',
										)}
									</div>
								</div>
							</Card>

							<Card
								title="WordPress administrator"
								description="Pre-generated wp-admin account for signing into your new WordPress dashboard."
							>
								<div className="space-y-4">
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text(
												'adminUsername',
												'WordPress administrator',
												'text',
												true,
												'adm_xxxxx',
												'font-mono',
											)}
											<Button
												type="button"
												variant="ghost"
												onClick={() =>
													setValues((prev) => ({
														...prev,
														adminUsername: generateWordPressUsername(),
													}))
												}
												className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground"
											>
												<RefreshCw size={12} aria-hidden="true" />
												New username
											</Button>
										</div>
										{text('adminEmail', 'Administrator email', 'email')}
									</div>

									<div className="space-y-2 border-t border-border pt-3">
										<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
											<span className="text-muted-foreground">
												Password policy (minimum 16 characters)
											</span>
											<span
												className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
													passwordStrong
														? 'bg-success-surface text-success'
														: 'bg-warning-surface text-warning'
												}`}
											>
												{passwordStrong
													? `Strong · ${passwordLength} chars`
													: `${passwordLength}/16 chars required`}
											</span>
										</div>
										<div className="space-y-2 text-sm">
											<label htmlFor="wp-admin-password" className="block">
												Administrator password
											</label>
											<div
												className="relative"
												data-testid="wp-password-field"
											>
												<Input
													id="wp-admin-password"
													className={`${inputClass} pr-28 font-mono`}
													type={showPassword ? 'text' : 'password'}
													required
													minLength={16}
													maxLength={128}
													autoComplete="new-password"
													value={values.adminPassword}
													onChange={(e) => {
														setCopiedPassword(false);
														setValues((prev) => ({
															...prev,
															adminPassword: e.target.value,
														}));
													}}
												/>
												<div className="absolute inset-y-1 right-1 flex items-center gap-0.5">
													<button
														type="button"
														aria-label={
															showPassword
																? 'Hide password'
																: 'Show password'
														}
														title={
															showPassword
																? 'Hide password'
																: 'Show password'
														}
														onClick={() =>
															setShowPassword((prev) => !prev)
														}
														className="inline-flex size-7 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
													>
														<PasswordVisibilityIcon
															visible={showPassword}
														/>
													</button>
													<button
														type="button"
														aria-label={
															copiedPassword
																? 'Password copied'
																: 'Copy password'
														}
														title={
															copiedPassword
																? 'Password copied'
																: 'Copy password'
														}
														onClick={async () => {
															try {
																await navigator.clipboard?.writeText(
																	values.adminPassword,
																);
																setCopiedPassword(true);
															} catch {
																setCopiedPassword(false);
															}
														}}
														className="inline-flex size-7 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
													>
														{copiedPassword ? (
															<Check
																size={15}
																aria-hidden="true"
																className="text-success"
															/>
														) : (
															<ClipboardCopyIcon />
														)}
													</button>
													<button
														type="button"
														aria-label="Regenerate password"
														title="Regenerate password"
														onClick={() => {
															setCopiedPassword(false);
															setValues((prev) => ({
																...prev,
																adminPassword:
																	generateWordPressPassword(),
															}));
														}}
														className="inline-flex size-7 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
													>
														<RefreshCw size={15} aria-hidden="true" />
													</button>
												</div>
											</div>
										</div>
										<p className="text-xs text-muted-foreground">
											The password is encrypted for provisioning and is never
											returned by the website API.
										</p>
									</div>
								</div>
							</Card>

							<Card>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-1">
										<h2 className="font-heading text-base font-semibold">
											Hosting &amp; PHP settings
										</h2>
										<p className="text-xs text-muted-foreground">
											PHP {runtime.php.version} ·{' '}
											{runtime.php.opcache ? 'OPcache on' : 'OPcache off'} ·{' '}
											{runtime.memory_mib} MiB container · {runtime.cpu_cores}{' '}
											CPU cores · {runtime.restart_policy}
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										aria-expanded={showResources}
										onClick={() => setShowResources((prev) => !prev)}
									>
										{showResources ? 'Hide settings' : 'Customize'}
										<ChevronDown
											size={14}
											aria-hidden="true"
											className={
												showResources
													? 'rotate-180 transition-transform'
													: 'transition-transform'
											}
										/>
									</Button>
								</div>
								{showResources && (
									<div className="mt-4 border-t border-border pt-4">
										<RuntimeFields
											value={runtime}
											onChange={setRuntime}
											onPhpVersionChange={(version) =>
												setPhpOverride(
													version === inheritedPhpVersion
														? undefined
														: version,
												)
											}
											phpOverrideLabel={
												phpOverride &&
												(selectedProject?.defaultPhpVersion
													? 'Overrides the project PHP default'
													: 'Overrides the global PHP default')
											}
											versions={preferencesQuery.data?.phpVersions}
										/>
									</div>
								)}
							</Card>
						</div>

						<div className="lg:col-span-4 lg:sticky lg:top-6">
							<Card>
								<div className="space-y-4">
									<div className="flex items-center gap-3 border-b border-border pb-3">
										<WebsiteOptionArt id="wordpress" />
										<div>
											<h2 className="font-heading text-base font-semibold">
												Provisioning summary
											</h2>
											<p className="text-xs text-muted-foreground">
												Ready to deploy on your selected host
											</p>
										</div>
									</div>

									<dl className="divide-y divide-border text-xs">
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Domain</dt>
											<dd className="min-w-0 truncate font-mono font-medium text-foreground">
												{values.hostname || 'Not set yet'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Server</dt>
											<dd className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
												<span className="truncate">
													{selectedServer
														? selectedServer.server.name
														: 'Choose a server'}
												</span>
												{selectedServer?.server.isLocal && (
													<span className="shrink-0 rounded-full border border-primary/20 bg-accent px-1.5 py-0.2 text-[10px] font-medium text-accent-foreground">
														Local
													</span>
												)}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Database</dt>
											<dd className="min-w-0 truncate text-foreground">
												{selectedDatabaseInstance
													? `${selectedDatabaseInstance.name} (${selectedDatabaseInstance.observedState})`
													: 'Not selected'}
											</dd>
										</div>
										{selectedProject && (
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">Project</dt>
												<dd className="min-w-0 truncate text-foreground">
													{selectedProject.name}
												</dd>
											</div>
										)}
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Site slug</dt>
											<dd className="min-w-0 truncate font-mono text-foreground">
												{values.name || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Admin user</dt>
											<dd className="min-w-0 truncate font-mono text-foreground">
												{values.adminUsername || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Admin email</dt>
											<dd className="min-w-0 truncate text-foreground">
												{values.adminEmail || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Stack</dt>
											<dd className="text-foreground">
												PHP {runtime.php.version} · {runtime.memory_mib} MiB
											</dd>
										</div>
									</dl>

									<div className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
										<p className="font-medium text-foreground">
											Included automatically
										</p>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>Isolated persistent WordPress volume</span>
										</div>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>Dedicated MariaDB database &amp; user</span>
										</div>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>Managed HTTP virtual host route</span>
										</div>
									</div>

									{create.error && (
										<p
											role="alert"
											className="rounded-md border border-destructive/25 bg-danger-surface px-3 py-2 text-xs text-destructive"
										>
											{create.error.message}
										</p>
									)}

									<Button
										type="submit"
										className="w-full"
										disabled={waitingForPhpDefaults}
									>
										{create.isPending
											? 'Queuing website…'
											: 'Provision WordPress'}
									</Button>
								</div>
							</Card>
						</div>
					</div>
				</fieldset>
			</form>
		</>
	);
}
export function HostedWebsite({ id, tab }: { id: string; tab: string }) {
	const query = useQuery({
			queryKey: ['website', id],
			queryFn: async () => unwrap(await getWebsite({ data: id })),
			refetchInterval: 5000,
		}),
		cache = useQueryClient();
	const routing = useQuery({
		queryKey: ['website-routing', id],
		queryFn: async () => unwrap(await getWebsiteRouting({ data: id })),
		enabled: tab === 'domains',
		refetchInterval: 15000,
	});
	const redirectWebsites = useQuery({
		queryKey: ['websites'],
		queryFn: async () => unwrap(await getWebsites()),
		enabled: tab === 'domains',
	});
	const phpPreferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
		enabled: tab === 'settings',
	});
	const phpProjects = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
		enabled: tab === 'settings' && Boolean(query.data?.projectId),
	});
	const projectPhp = phpProjects.data?.find(
		({ id }) => id === query.data?.projectId,
	)?.defaultPhpVersion;
	const websitePhpDefault = projectPhp ?? phpPreferences.data?.defaultPhpVersion;
	const [alias, setAlias] = useState('');
	const [runtimeDraft, setRuntimeDraft] = useState<WebsiteRuntime | null>(null);
	const [ack, setAck] = useState(false),
		[purgeData, setPurgeData] = useState(false),
		[purgeDatabase, setPurgeDatabase] = useState(false),
		[confirmation, setConfirmation] = useState('');
	const command = useMutation({
		mutationFn: async (
			value: Partial<WebsiteCommand> & { command: WebsiteCommand['command'] },
		) =>
			unwrap(
				await mutateWebsite({
					data: {
						id,
						idempotencyKey: crypto.randomUUID(),
						purgeData: false,
						purgeDatabase: false,
						acknowledgeNoBackup: ack,
						...value,
					},
				}),
			),
		onSuccess: (_, submitted) => {
			if (submitted.domainChange?.action === 'add') setAlias('');
			return cache.invalidateQueries({ queryKey: ['website', id] });
		},
	});
	const site = query.data,
		parsed = websiteObservationSchema.safeParse(site?.observation),
		observation = parsed.success ? parsed.data : null;
	if (!site)
		return (
			<>
				<PageHeader title="Website" />
				{query.error ? (
					<p role="alert">{query.error.message}</p>
				) : (
					<p role="status">Loading website…</p>
				)}
			</>
		);
	const websiteOrigin = observation?.primary_https
		? `https://${site.primaryDomain}`
		: `http://${site.primaryDomain}:${observation?.http_port ?? 8080}`;
	const busy = command.isPending || ['Pending', 'Running'].includes(site.provisioningStatus);
	if (site.runtime.github) {
		const github = site.runtime.github;
		return (
			<>
				<PageHeader
					title={site.name}
					description={`${site.primaryDomain} · ${site.runtime.type === 'github-static' ? 'GitHub static site' : 'GitHub Compose application'}`}
				>
					<Button
						disabled={busy || site.observedState === 'deleted'}
						onClick={() => command.mutate({ command: 'redeploy' })}
					>
						Deploy latest commit
					</Button>
					{(['start', 'stop', 'restart'] as const).map((action) => (
						<Button
							key={action}
							variant="outline"
							disabled={busy || site.observedState === 'deleted'}
							onClick={() => command.mutate({ command: action })}
						>
							{action[0]!.toUpperCase() + action.slice(1)}
						</Button>
					))}
				</PageHeader>
				{(query.error || command.error) && (
					<p
						className="rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
						role="alert"
					>
						{query.error?.message ?? command.error?.message}
					</p>
				)}
				<div className="grid items-start gap-5 min-[68.8125rem]:grid-cols-[2fr_1fr]">
					<Card title="GitHub deployment">
						<dl className="grid grid-cols-2 gap-[18px] md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
							<div>
								<dt>Repository</dt>
								<dd>
									<a
										className="underline"
										href={`https://github.com/${github.repository}`}
										target="_blank"
										rel="noreferrer"
									>
										{github.repository}
									</a>
								</dd>
							</div>
							<div>
								<dt>Branch</dt>
								<dd>{github.branch}</dd>
							</div>
							<div>
								<dt>Deployed commit</dt>
								<dd>
									{observation?.deployment?.commit?.slice(0, 12) ||
										'Not deployed'}
								</dd>
							</div>
							<div>
								<dt>Automatic deployment</dt>
								<dd>{github.auto_deploy ? 'On push' : 'Manual'}</dd>
							</div>
							<div>
								<dt>Project directory</dt>
								<dd>{github.root}</dd>
							</div>
							<div>
								<dt>Status</dt>
								<dd>
									{site.observedState} · {site.provisioningStatus}
								</dd>
							</div>
							{site.runtime.type === 'github-static' ? (
								<>
									<div>
										<dt>Build command</dt>
										<dd>{github.build_command}</dd>
									</div>
									<div>
										<dt>Output directory</dt>
										<dd>{github.output}</dd>
									</div>
								</>
							) : (
								<>
									<div>
										<dt>Compose file</dt>
										<dd>{github.compose_file}</dd>
									</div>
									<div>
										<dt>HTTP service</dt>
										<dd>
											{github.service}:{github.port}
										</dd>
									</div>
								</>
							)}
						</dl>
					</Card>
					<Card title="Persistent storage">
						<p className="break-all">/var/lib/syscraft/github-{id}</p>
						<p className="text-sm text-muted-foreground mt-3">
							Website files and Compose data remain when containers are rebuilt.
							GitHub credentials are not passed to builds or applications.
						</p>
						<NavLink href="/settings" className="underline inline-block mt-4">
							Manage GitHub App access
						</NavLink>
					</Card>
				</div>
				<OperationPanel resourceId={id} />
				{observation?.container_id && (
					<DockerLogs serverId={site.serverId} id={observation.container_id} />
				)}
				<Card title="Delete website">
					<div className="space-y-4">
						<label className="flex items-center gap-2">
							<Input
								type="checkbox"
								checked={purgeData}
								onChange={(event) => setPurgeData(event.target.checked)}
							/>
							Also delete repository files, builds and application data
						</label>
						<label className="flex items-center gap-2">
							<Input
								type="checkbox"
								checked={ack}
								onChange={(event) => setAck(event.target.checked)}
							/>
							I understand there is no automatic recovery point
						</label>
						<FieldGroup asChild>
							<label>
								<span>Type the website name to confirm</span>
								<Input
									value={confirmation}
									onChange={(event) => setConfirmation(event.target.value)}
								/>
							</label>
						</FieldGroup>
						<Button
							variant="outline"
							disabled={
								busy ||
								confirmation !== site.name ||
								(purgeData && !ack) ||
								site.observedState === 'deleted'
							}
							onClick={() => command.mutate({ command: 'delete', purgeData })}
						>
							Delete website
						</Button>
					</div>
				</Card>
			</>
		);
	}
	const wp = observation?.wordpress;
	const gitConfig = site.runtime.git;
	const isDefaultNginx = site.runtime.type === 'default-nginx';
	const list = (kind: 'plugins' | 'themes') =>
		Array.isArray(wp?.[kind]) ? (wp[kind] as Array<Record<string, string>>) : [];
	const tabNames = gitConfig
		? [
				'overview',
				'domains',
				'deployments',
				'environments',
				'files',
				'settings',
				'logs',
				'activity',
			]
		: isDefaultNginx
			? [
					'overview',
					'domains',
					'environments',
					'files',
					'security',
					'settings',
					'logs',
					'activity',
				]
			: [
					'overview',
					'domains',
					'wordpress',
					'staging',
					'maintenance',
					'environments',
					'files',
					'security',
					'settings',
					'logs',
					'activity',
				];
	return (
		<>
			<PageHeader
				title={site.name}
				description={`${site.primaryDomain} · ${
					gitConfig
						? site.runtime.type === 'git-static'
							? 'Git static site'
							: 'Git container app'
						: isDefaultNginx
							? 'Default Nginx site'
							: 'WordPress'
				} · ${site.observedState}`}
				children={
					<div className="flex gap-2">
						{gitConfig ? (
							<NavLink href={`/websites/${id}/deployments`}>
								<Button type="button" variant="outline">
									Deployments
								</Button>
							</NavLink>
						) : !isDefaultNginx ? (
							<NavLink href={`/websites/${id}/clone`}>
								<Button
									type="button"
									variant="outline"
									disabled={site.observedState === 'deleted'}
								>
									Clone
								</Button>
							</NavLink>
						) : null}
						{(['start', 'stop', 'restart'] as const).map((action) => (
							<Button
								key={action}
								variant="outline"
								disabled={busy || site.observedState === 'deleted'}
								onClick={() => command.mutate({ command: action })}
							>
								{action[0]!.toUpperCase() + action.slice(1)}
							</Button>
						))}
					</div>
				}
			/>
			<Tabs
				active={`/websites/${id}${tab === 'overview' ? '' : `/${tab}`}`}
				items={tabNames.map((v) => ({
					label: v === 'wordpress' ? 'WordPress' : v[0]!.toUpperCase() + v.slice(1),
					href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
				}))}
			/>
			{site.environmentKind === 'staging' && site.sourceWebsiteId && (
				<Card title="Staging environment">
					<p className="mb-2 text-sm text-muted-foreground">
						Isolated staging environment linked to production site.
					</p>
					<NavLink href={`/websites/${site.sourceWebsiteId}/staging/${id}`}>
						Manage staging sync & promotion
					</NavLink>
				</Card>
			)}
			{query.error && (
				<p role="alert">
					Observation unavailable: {query.error.message}. Cached values may be stale.
				</p>
			)}
			{site.observationError && (
				<p role="alert">
					Live observation is unavailable. The configuration and resource information
					below may be stale.
				</p>
			)}
			{command.error && <p role="alert">{command.error.message}</p>}
			{!site.lastDeploymentAt &&
				['Failed', 'Interrupted', 'Cancelled'].includes(site.provisioningStatus) && (
					<Card title="Deployment needs attention">
						<p>
							Review the completed steps and error below. Retry verifies existing
							managed resources and preserves persistent data.
						</p>
						<Button
							disabled={busy}
							onClick={() => command.mutate({ command: 'retry' })}
						>
							Retry deployment
						</Button>
					</Card>
				)}
			{tab === 'overview' && (
				<div className="mb-5">
					<HostingTools id={id} />
					<WebsiteUsage
						serverId={site.serverId}
						containerId={observation?.container_id}
					/>
				</div>
			)}
			{tab === 'overview' && (
				<div className="grid lg:grid-cols-2 gap-5">
					<Card title="Runtime">
						<p>
							Status: {site.observedState} · Provisioning: {site.provisioningStatus}
						</p>
						{gitConfig ? (
							<>
								<p>
									Strategy: {gitConfig.buildStrategy} · Port {gitConfig.port} ·{' '}
									{site.runtime.memory_mib} MiB · {site.runtime.cpu_cores} CPU
									cores
								</p>
								<p className="text-xs text-muted-foreground break-all">
									{gitConfig.repositoryUrl} ({gitConfig.tag ?? gitConfig.branch})
								</p>
							</>
						) : isDefaultNginx ? (
							<p>
								Nginx 1.27 Alpine · {site.runtime.memory_mib} MiB ·{' '}
								{site.runtime.cpu_cores} CPU cores
							</p>
						) : (
							<p>
								PHP {site.runtime.php.version} · {site.runtime.memory_mib} MiB ·{' '}
								{site.runtime.cpu_cores} CPU cores
							</p>
						)}
						<p>
							Health:{' '}
							{observation?.healthy == null
								? 'Not measured'
								: observation.healthy
									? 'Healthy'
									: 'Unhealthy'}
						</p>
						<p>
							Last deployment:{' '}
							{site.lastDeploymentAt
								? new Date(site.lastDeploymentAt).toLocaleString()
								: 'Not completed'}
						</p>
						{observation?.drift.length ? (
							<p role="alert">Drift: {observation.drift.join(', ')}</p>
						) : null}
						{site.observedState === 'running' && site.lastDeploymentAt && (
							<a
								href={websiteOrigin}
								target="_blank"
								rel="noreferrer"
								className="underline"
							>
								Open website
							</a>
						)}
					</Card>
					<Card title="Persistent resources">
						<p>Files: {observation?.volume_id ?? 'Not provisioned'}</p>
						{isDefaultNginx ? (
							<p className="text-sm text-muted-foreground">
								Static welcome root managed via the Files tab (no database
								required).
							</p>
						) : (
							<>
								<p>
									Database:{' '}
									{site.database ? (
										<NavLink href={`/databases/${site.database.id}`}>
											{site.database.name} · {site.database.instanceName}
										</NavLink>
									) : (
										<>
											{observation?.database_name ?? 'Pending'} · Existing
											MariaDB
										</>
									)}{' '}
									server
								</p>
								<p>Database user: {observation?.database_user ?? 'Pending'}</p>
							</>
						)}
						<p>Private network: {observation?.network_id ?? 'Pending'}</p>
						<p className="text-sm mt-3">
							Deleting a website keeps its files and database unless you explicitly
							choose to remove them.
						</p>
					</Card>
				</div>
			)}
			{tab === 'security' ? (
				<WebsiteSecurity websiteId={id} serverId={site.serverId} />
			) : null}
			{tab === 'domains' && (
				<Card title="Hostname routes">
					<p className="mb-3 text-sm">
						{observation?.http_port
							? `Observed HTTP port ${observation.http_port}`
							: 'HTTP port unavailable'}
					</p>
					{routing.error && (
						<p role="alert">Unable to observe Traefik: {routing.error.message}</p>
					)}
					{site.lastDeploymentAt && site.desiredState !== 'deleted' && (
						<form
							className="flex flex-wrap items-end gap-3 py-3"
							onSubmit={(event) => {
								event.preventDefault();
								command.mutate({
									command: 'domain',
									domainChange: { action: 'add', hostname: alias },
								});
							}}
						>
							<Field label="Additional hostname">
								<Input
									value={alias}
									required
									maxLength={253}
									onChange={(event) => setAlias(event.target.value)}
								/>
							</Field>
							<Button type="submit" disabled={busy}>
								Add alias
							</Button>
						</form>
					)}
					{site.domains.map((domain) => {
						const observed = routing.error
							? undefined
							: routing.data?.find((row) => row.hostname === domain.hostname);
						return (
							<DomainDns
								key={domain.hostname}
								siteId={id}
								serverId={site.serverId}
								domain={domain}
								routeStatus={observed?.status}
								routingPending={routing.isPending}
								tls={observed?.tls}
								redirectTarget={observed?.redirectTarget}
								redirectDestinations={
									redirectWebsites.data?.filter(
										(website) =>
											website.id !== id &&
											website.serverId === site.serverId &&
											website.observedState === 'running',
									) ?? []
								}
								onCrossSiteRedirect={(target, permanent) =>
									command.mutate({
										command: 'domain',
										domainChange: {
											action: 'set_cross_site_redirect',
											hostname: domain.hostname,
											target_website_id: target,
											permanent,
										},
									})
								}
								redirect={observed?.redirect}
								onRedirectChange={
									observed?.status === 'enabled' &&
									!domain.primary &&
									site.lastDeploymentAt &&
									site.desiredState !== 'deleted'
										? (permanent) =>
												command.mutate({
													command: 'domain',
													domainChange:
														permanent === null
															? {
																	action: 'clear_redirect',
																	hostname: domain.hostname,
																}
															: {
																	action: 'set_redirect',
																	hostname: domain.hostname,
																	permanent,
																},
												})
										: undefined
								}
								canRequestCertificate={
									observed?.canRequestCertificate &&
									Boolean(site.lastDeploymentAt) &&
									site.desiredState !== 'deleted'
								}
								primaryHttps={domain.primary && observation?.primary_https === true}
								onCanonicalChange={
									domain.primary &&
									site.observedState === 'running' &&
									(observation?.primary_https || observed?.tls === 'configured')
										? (https) =>
												command.mutate({
													command: 'domain',
													domainChange: {
														action: https ? 'use_https' : 'use_http',
														hostname: domain.hostname,
													},
												})
										: undefined
								}
								onTlsChange={(action) =>
									command.mutate({
										command: 'domain',
										domainChange: { action, hostname: domain.hostname },
									})
								}
								onRemove={
									!domain.primary &&
									site.lastDeploymentAt &&
									site.desiredState !== 'deleted'
										? () =>
												command.mutate({
													command: 'domain',
													domainChange: {
														action: 'remove',
														hostname: domain.hostname,
													},
												})
										: undefined
								}
								onPromote={
									!domain.primary &&
									site.observedState === 'running' &&
									site.lastDeploymentAt
										? (permanent) =>
												command.mutate({
													command: 'domain',
													domainChange: {
														action: 'promote',
														hostname: domain.hostname,
														permanent,
													},
												})
										: undefined
								}
								routeChangePending={busy}
							/>
						);
					})}
					<p className="mt-4 text-sm">
						HTTP stays available while Traefik handles certificate requests.
					</p>
					<OperationPanel serverId={site.serverId} resourceId={id} />
				</Card>
			)}
			{tab === 'wordpress' && (
				<div className="space-y-5">
					<Card title="WordPress">
						<p>Installed version: {String(wp?.version ?? 'Pending')}</p>
						<p>
							PHP {site.runtime.php.version} · {list('plugins').length} plugins ·{' '}
							{list('themes').length} themes
						</p>
						<p>
							Core updates:{' '}
							{wp?.core_updates?.length
								? wp.core_updates.join(', ')
								: 'No available versions reported. Use Check core updates to refresh.'}
						</p>
						{site.observedState === 'running' && site.lastDeploymentAt && (
							<a
								className="underline"
								href={`${websiteOrigin}/wp-admin/`}
								target="_blank"
								rel="noreferrer"
							>
								Open WordPress administration
							</a>
						)}

						<div className="flex gap-3 mt-4">
							{[
								['info', 'Refresh WordPress'],
								['core_check', 'Check core updates'],
								['core_update', 'Update core (minor)'],
							].map(([value, label]) => (
								<Button
									key={value}
									disabled={
										busy || !observation || (value === 'core_update' && !ack)
									}
									onClick={() =>
										command.mutate({
											command: 'wordpress',
											wordpressCommand:
												value as WebsiteCommand['wordpressCommand'],
										})
									}
								>
									{label}
								</Button>
							))}
						</div>
						<label className="block text-sm mt-4">
							<Input
								type="checkbox"
								checked={ack}
								onChange={(e) => setAck(e.target.checked)}
							/>{' '}
							I understand updates have no automatic backup or rollback.
						</label>
					</Card>
					{(['plugins', 'themes'] as const).map((kind) => (
						<Card key={kind} title={kind === 'plugins' ? 'Plugins' : 'Themes'}>
							{list(kind).length === 0 ? (
								<p>No inventory available. Refresh WordPress after provisioning.</p>
							) : (
								list(kind).map((row) => (
									<div
										key={row.name}
										className="flex flex-wrap justify-between gap-3 border-b py-3"
									>
										<span>
											{row.name} · {row.version} · {row.status}{' '}
											{row.update === 'available'
												? `· Update ${row.update_version}`
												: ''}
										</span>
										<div className="flex gap-2">
											<Button
												variant="outline"
												disabled={busy}
												onClick={() =>
													command.mutate({
														command: 'wordpress',
														wordpressCommand:
															kind === 'plugins'
																? row.status === 'active'
																	? 'plugin_deactivate'
																	: 'plugin_activate'
																: 'theme_activate',
														slug: row.name,
													})
												}
											>
												{row.status === 'active' && kind === 'plugins'
													? 'Deactivate'
													: 'Activate'}
											</Button>
											<Button
												variant="outline"
												disabled={busy || !ack}
												onClick={() =>
													command.mutate({
														command: 'wordpress',
														wordpressCommand:
															kind === 'plugins'
																? 'plugin_update'
																: 'theme_update',
														slug: row.name,
													})
												}
											>
												Update
											</Button>
										</div>
									</div>
								))
							)}
							<Button
								className="mt-4"
								disabled={busy || !ack}
								onClick={() =>
									command.mutate({
										command: 'wordpress',
										wordpressCommand:
											kind === 'plugins' ? 'plugins_update' : 'themes_update',
									})
								}
							>
								Update all {kind}
							</Button>
						</Card>
					))}
				</div>
			)}
			{tab === 'logs' &&
				(observation?.container_id ? (
					<DockerLogs serverId={site.serverId} id={observation.container_id} />
				) : (
					<Card>
						<p>Container logs become available after runtime creation.</p>
					</Card>
				))}
			{tab === 'settings' && (
				<div className="mb-5">
					<Card title="Runtime configuration">
						<p className="text-sm mb-4">
							Saving recreates the WordPress container and requires downtime. Files
							and the database are retained. No automatic rollback or backup is
							created.
						</p>
						<RuntimeFields
							value={runtimeDraft ?? site.runtime}
							versions={phpPreferences.data?.phpVersions}
							phpOverrideLabel={
								websitePhpDefault &&
								(!site.projectId || phpProjects.data) &&
								(runtimeDraft ?? site.runtime).php.version !== websitePhpDefault
									? projectPhp
										? 'Overrides the project PHP default'
										: 'Overrides the global PHP default'
									: undefined
							}
							onChange={setRuntimeDraft}
						/>
						<label className="block mt-4 text-sm">
							<Input
								type="checkbox"
								checked={ack}
								onChange={(e) => setAck(e.target.checked)}
							/>{' '}
							I acknowledge downtime and the absence of an automatic recovery point.
						</label>
						<Button
							className="mt-4"
							disabled={
								busy ||
								!ack ||
								(!runtimeDraft && site.provisioningStatus === 'Succeeded') ||
								site.observedState === 'deleted'
							}
							onClick={() =>
								command.mutate({
									command: 'configure',
									runtime: runtimeDraft ?? site.runtime,
								})
							}
						>
							Save and recreate runtime
						</Button>
					</Card>
				</div>
			)}
			{tab === 'settings' && (
				<Card title="Remove website">
					<p>
						The shared database server and router are preserved. Files and the website
						database are retained by default.
					</p>
					<label className="block mt-4">
						<Input
							type="checkbox"
							checked={purgeData}
							onChange={(e) => setPurgeData(e.target.checked)}
						/>{' '}
						Permanently delete website files
					</label>
					<label className="block">
						<Input
							type="checkbox"
							checked={purgeDatabase}
							disabled={Boolean(site.database)}
							onChange={(e) => setPurgeDatabase(e.target.checked)}
						/>{' '}
						Permanently delete website database and user
					</label>
					{site.database && (
						<p className="text-sm">
							The managed database is retained. After removal, detach this website and
							delete its database explicitly from{' '}
							<NavLink href={`/databases/${site.database.id}`}>
								database management
							</NavLink>
							.
						</p>
					)}
					{(purgeData || purgeDatabase) && (
						<label className="block">
							<Input
								type="checkbox"
								checked={ack}
								onChange={(e) => setAck(e.target.checked)}
							/>{' '}
							I understand this cannot be recovered automatically.
						</label>
					)}
					<Field label={`Type ${site.name} to remove this website`}>
						<Input
							className={inputClass}
							value={confirmation}
							onChange={(e) => setConfirmation(e.target.value)}
						/>
					</Field>
					<Button
						className="mt-4"
						disabled={
							busy ||
							confirmation !== site.name ||
							((purgeData || purgeDatabase) && !ack) ||
							site.observedState === 'deleted'
						}
						onClick={() =>
							command.mutate({ command: 'delete', purgeData, purgeDatabase })
						}
					>
						Remove website
					</Button>
				</Card>
			)}
			{['overview', 'activity'].includes(tab) && (
				<div className="mt-5">
					<OperationPanel serverId={site.serverId} resourceId={id} />
				</div>
			)}
		</>
	);
}

type WebsiteDomain = NonNullable<Awaited<ReturnType<typeof getWebsite>>['data']>['domains'][number];
const dnsStatus = {
	resolved: 'Resolved',
	no_data: 'No records',
	not_found: 'DNS name not found',
	timeout: 'Resolver timed out',
	unavailable: 'Resolver unavailable',
};
const routeLabels = {
	enabled: 'Enabled in Traefik',
	disabled: 'Router disabled',
	missing: 'Hostname missing from managed router',
	mismatched: 'Managed router configuration differs',
	stopped: 'Traefik stopped',
	not_installed: 'Traefik is not installed',
	unavailable: 'Routing observation unavailable',
};
function DomainDns({
	siteId,
	serverId,
	domain,
	routeStatus,
	routingPending,
	onRemove,
	onPromote,
	tls,
	redirect,
	redirectTarget,
	redirectDestinations,
	onCrossSiteRedirect,
	onRedirectChange,
	canRequestCertificate,
	onTlsChange,
	primaryHttps,
	onCanonicalChange,
	routeChangePending,
}: {
	siteId: string;
	serverId: string;
	domain: WebsiteDomain;
	routeStatus?: keyof typeof routeLabels;
	routingPending: boolean;
	onRemove?: () => void;
	onPromote?: (permanent?: boolean) => void;
	tls?: 'configured' | 'degraded' | null;
	redirect?: 'permanent' | 'temporary' | null;
	redirectTarget?: string | null;
	redirectDestinations: { id: string; name: string; primaryDomain: string }[];
	onCrossSiteRedirect: (target: string, permanent: boolean) => void;
	onRedirectChange?: (permanent: boolean | null) => void;
	canRequestCertificate?: boolean;
	onTlsChange: (action: 'request_certificate' | 'disable_tls') => void;
	primaryHttps: boolean;
	onCanonicalChange?: (https: boolean) => void;
	routeChangePending: boolean;
}) {
	const [destination, setDestination] = useState('');
	const [permanent, setPermanent] = useState(false);
	const [formerPrimary, setFormerPrimary] = useState('keep');
	const client = useQueryClient();
	const inspection = useMutation({
		mutationFn: async () =>
			unwrap(
				await inspectWebsiteDns({ data: { websiteId: siteId, hostname: domain.hostname } }),
			),
		onSuccess: () => client.invalidateQueries({ queryKey: ['website', siteId] }),
	});
	const certificate = useMutation({
		mutationFn: async () =>
			unwrap(
				await inspectWebsiteTls({ data: { websiteId: siteId, hostname: domain.hostname } }),
			),
	});
	const latestCertificate = [certificate.data, domain.certificateInspection]
		.filter((inspection) => inspection != null)
		.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];

	const result = inspection.data ?? domain.dnsInspection;
	return (
		<section className="space-y-2 border-t py-3">
			<h3 className="break-all font-medium">
				{domain.hostname}
				{domain.primary ? ' · Primary' : ''}
			</h3>
			<p className="text-sm">
				{routingPending
					? 'Checking local routing…'
					: routeLabels[routeStatus ?? 'unavailable']}
			</p>
			<Button
				variant="outline"
				disabled={inspection.isPending}
				onClick={() => inspection.mutate()}
			>
				{inspection.isPending ? 'Checking DNS…' : 'Inspect DNS'}
			</Button>
			{tls && (
				<p className="text-sm">
					{tls === 'configured' ? 'ACME route configured.' : 'HTTPS router degraded.'}
				</p>
			)}
			{canRequestCertificate && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('request_certificate')}
				>
					Request certificate
				</Button>
			)}
			{tls && !primaryHttps && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('disable_tls')}
				>
					Disable TLS route
				</Button>
			)}
			{onCanonicalChange && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onCanonicalChange(!primaryHttps)}
				>
					{primaryHttps ? 'Use HTTP for WordPress' : 'Use HTTPS for WordPress'}
				</Button>
			)}
			{tls === 'configured' && (
				<div className="space-y-2 py-2 text-sm">
					<Button
						variant="outline"
						disabled={certificate.isPending}
						onClick={() => certificate.mutate()}
					>
						{certificate.isPending ? 'Checking certificate…' : 'Inspect certificate'}
					</Button>
					{certificate.error && <p role="alert">{certificate.error.message}</p>}
					{!latestCertificate && (
						<p>
							{domain.certificateCheckClaimedAt
								? 'Certificate status unknown.'
								: 'Certificate check pending.'}
						</p>
					)}
					{!latestCertificate?.endpoints.some(
						({ status }) => status === 'active' || status === 'expiring',
					) && (
						<NavLink href={`/proxy/${serverId}`} className="underline">
							View Traefik logs for ACME challenge details
						</NavLink>
					)}
					{latestCertificate && (
						<>
							<p>Checked {new Date(latestCertificate.checkedAt).toLocaleString()}</p>
							{latestCertificate.endpoints.length === 0 && (
								<p>No matching public endpoint was available to check.</p>
							)}
							{latestCertificate.endpoints.map((endpoint) => (
								<p key={endpoint.address} className="break-words">
									{endpoint.address} · {endpoint.status}
									{endpoint.expiresAt &&
										` · Expires ${new Date(endpoint.expiresAt).toLocaleString()}`}
								</p>
							))}
							{latestCertificate.omitted > 0 && (
								<p>
									{latestCertificate.omitted} additional endpoints were not
									checked.
								</p>
							)}
						</>
					)}
				</div>
			)}
			{onRedirectChange && (
				<div className="flex flex-wrap items-center gap-2 py-2 text-sm">
					{redirect && (
						<p>
							HTTP {redirect} redirect to {redirectTarget ?? 'the primary domain'}.
						</p>
					)}
					{redirect !== 'temporary' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(false)}
						>
							Set temporary HTTP redirect
						</Button>
					)}
					{redirect !== 'permanent' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(true)}
						>
							Set permanent HTTP redirect
						</Button>
					)}
					{redirect && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(null)}
						>
							Clear HTTP redirect
						</Button>
					)}
				</div>
			)}
			{onRedirectChange && redirectDestinations.length > 0 && (
				<form
					className="space-y-2 py-2 text-sm"
					onSubmit={(event) => {
						event.preventDefault();
						onCrossSiteRedirect(destination, permanent);
					}}
				>
					<Field label="Redirect destination website">
						<SearchableSelect
							value={destination}
							onChange={(event) => setDestination(event.target.value)}
							required
						>
							<option value="">Select a website</option>
							{redirectDestinations.map((site) => (
								<option key={site.id} value={site.id}>
									{site.name} · {site.primaryDomain}
								</option>
							))}
						</SearchableSelect>
					</Field>
					<label className="flex items-center gap-2">
						<Input
							type="checkbox"
							checked={permanent}
							onChange={(event) => setPermanent(event.target.checked)}
						/>
						Permanent redirect
					</label>
					<Button
						type="submit"
						variant="outline"
						disabled={routeChangePending || !destination}
					>
						Set cross-site HTTP redirect
					</Button>
				</form>
			)}
			{onPromote && (
				<Field label="Former primary HTTP routing">
					<SearchableSelect
						value={formerPrimary}
						onChange={(event) => setFormerPrimary(event.target.value)}
					>
						<option value="keep">Keep serving the old address</option>
						<option value="temporary">Redirect temporarily</option>
						<option value="permanent">Redirect permanently</option>
					</SearchableSelect>
				</Field>
			)}
			{onPromote && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={`Make ${domain.hostname} primary`}
					onClick={() =>
						onPromote(
							formerPrimary === 'keep' ? undefined : formerPrimary === 'permanent',
						)
					}
				>
					Make primary
				</Button>
			)}
			{onRemove && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={`Remove alias ${domain.hostname}`}
					onClick={onRemove}
				>
					Remove alias
				</Button>
			)}
			{inspection.error && <p role="alert">{inspection.error.message}</p>}
			{result && (
				<div className="space-y-2 break-words text-sm">
					<p>
						Checked{' '}
						<time dateTime={result.checkedAt}>
							{new Date(result.checkedAt).toLocaleString()}
						</time>
					</p>
					<dl className="grid gap-1">
						{(['a', 'aaaa', 'cname'] as const).map((key) => (
							<div key={key}>
								<dt className="inline font-medium">{key.toUpperCase()} </dt>
								<dd className="inline">
									{result.observed[key].records.join(', ') ||
										dnsStatus[result.observed[key].status]}
								</dd>
							</div>
						))}
					</dl>
					<p>Expected endpoint {result.expected.endpoint}</p>
					<p>
						Expected addresses {result.expected.addresses.join(', ') || 'unavailable'}
					</p>
					{(['a', 'aaaa'] as const).map((key) => {
						const record = result.expected[key];
						return record && record.status !== 'resolved' ? (
							<p key={key}>
								Endpoint {key.toUpperCase()} lookup · {dnsStatus[record.status]}
							</p>
						) : null;
					})}
					<p>
						Matching addresses {result.matchedAddresses.join(', ') || 'none observed'}
					</p>
					<p className="text-muted-foreground">
						DNS records describe resolution. Domain ownership is unverified.
					</p>
				</div>
			)}
		</section>
	);
}
