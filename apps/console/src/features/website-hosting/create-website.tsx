import { defaultPhpVersion, type WebsiteRuntime } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
	Badge,
	Card,
	CopyButton,
	FormField,
	INPUT_CLASS,
	NavLink,
	PageHeader,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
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
import { getInfrastructure, getPreferences } from '@/lib/infrastructure.functions';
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
import { addWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';
import { DeploymentProjectPicker } from '../deployment-project-picker';
import { CreateGithubWebsite } from '../github';
import { defaults, RuntimeFields } from './runtime-fields';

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

function getWebsiteCreationOptions(): ReadonlyArray<{
	id: WebsiteOptionId;
	title: string;
	badge: string;
	recommended?: boolean;
	tags: ReadonlyArray<string>;
	cta: string;
	description: string;
}> {
	return [
		{
			id: 'wordpress',
			title: m.nav_wordpress(),
			badge: m.create_site_opt_wp_badge(),
			recommended: true,
			tags: ['PHP', 'MariaDB', m.nav_staging()],
			cta: m.create_site_opt_wp_cta(),
			description: m.create_site_opt_wp_desc(),
		},
		{
			id: 'default-nginx',
			title: m.create_site_opt_nginx_title(),
			badge: m.create_site_opt_nginx_badge(),
			tags: [
				'Nginx 1.27',
				m.create_site_opt_nginx_tag_html(),
				m.create_site_opt_nginx_tag_fm(),
			],
			cta: m.create_site_opt_nginx_cta(),
			description: m.create_site_opt_nginx_desc(),
		},
		{
			id: 'github-static',
			title: m.create_site_opt_gh_static_title(),
			badge: m.create_site_opt_gh_static_badge(),
			tags: [m.create_site_opt_gh_static_tag_build(), m.create_site_opt_gh_static_tag_auto()],
			cta: m.create_site_opt_gh_static_cta(),
			description: m.create_site_opt_gh_static_desc(),
		},
		{
			id: 'github-compose',
			title: m.create_site_opt_gh_compose_title(),
			badge: m.create_site_opt_gh_compose_badge(),
			tags: ['Docker Compose', m.create_site_opt_gh_compose_tag_multi()],
			cta: m.create_site_opt_gh_compose_cta(),
			description: m.create_site_opt_gh_compose_desc(),
		},
		{
			id: 'git-repo',
			title: m.create_site_opt_git_title(),
			badge: 'HTTPS / SSH',
			tags: [m.create_site_opt_git_tag_strategy(), m.create_site_opt_git_tag_rollback()],
			cta: m.create_site_opt_git_cta(),
			description: m.create_site_opt_git_desc(),
		},
	];
}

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
	const [showAlias, setShowAlias] = useState(false);
	const [showResources, setShowResources] = useState(false);
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const preferencesQuery = useQuery({
		queryKey: keys.preferences,
		queryFn: async () => unwrap(await getPreferences()),
	});
	const dbInstances = useQuery({
		queryKey: keys.databaseInstances,
		queryFn: async () => unwrap(await getDatabaseInstances()),
	});
	const projectsQuery = useQuery({
		queryKey: keys.projects,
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
				cache.invalidateQueries({ queryKey: keys.websites }),
				cache.invalidateQueries({ queryKey: keys.projects }),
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
		<FormField label={label}>
			<Input
				className={`${INPUT_CLASS}${extraClassName ? ` ${extraClassName}` : ''}`}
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
					setValues((prev) => ({ ...prev, [name]: nextValue }));
				}}
			/>
		</FormField>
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
					title={m.create_site_add_title()}
					description={
						selectedProject
							? m.create_site_add_desc_project({ name: selectedProject.name })
							: m.create_site_add_desc_default()
					}
				>
					{values.projectId && (
						<Button asChild variant="outline">
							<NavLink href={`/projects/${values.projectId}`}>
								<ArrowLeft size={14} aria-hidden="true" />
								{m.create_site_back_to_project()}
							</NavLink>
						</Button>
					)}
				</PageHeader>
				<div className="grid gap-5 md:grid-cols-2">
					{getWebsiteCreationOptions().map((option) => (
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
					title={m.create_site_nginx_title()}
					description={m.create_site_nginx_desc()}
				>
					<Button
						type="button"
						variant="outline"
						onClick={allWebsiteTypes}
						disabled={create.isPending}
					>
						<ArrowLeft size={14} aria-hidden="true" />
						{m.github_all_website_types()}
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
									title={m.create_site_domain_hosting_title()}
									description={m.create_site_nginx_domain_desc()}
								>
									<div className="space-y-4">
										<div className="space-y-2">
											{text(
												'hostname',
												m.github_field_primary_hostname(),
												'text',
												true,
												defaultDomain
													? m.create_site_hostname_placeholder_sub({
															domain: defaultDomain,
														})
													: m.create_site_hostname_placeholder_nginx(),
											)}
											{defaultDomain ? (
												<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
													<span>
														{m.create_site_default_domain({
															domain: defaultDomain,
														})}
													</span>
													<Button
														type="button"
														variant="outline"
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
														className="h-auto px-2 py-0.5 font-mono text-xs"
													>
														{m.create_site_new_subdomain()}
													</Button>
												</div>
											) : (
												!values.hostname &&
												values.name && (
													<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
														<span>
															{m.create_site_quick_local_domain()}
														</span>
														<Button
															type="button"
															variant="outline"
															onClick={() => {
																hostnameTouched.current = true;
																setValues((prev) => ({
																	...prev,
																	hostname: `${prev.name}.localhost`,
																}));
															}}
															className="h-auto px-2 py-0.5 font-mono text-xs"
														>
															{m.create_site_use_local_domain({
																name: values.name,
															})}
														</Button>
													</div>
												)
											)}
										</div>
										<div className="grid gap-4 sm:grid-cols-2">
											<FormField label={m.github_server_label()}>
												<SearchableSelect
													aria-label={m.github_server_label()}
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
														{m.github_choose_server()}
													</option>
													{servers.map(({ server }) => (
														<option key={server.id} value={server.id}>
															{server.name}
														</option>
													))}
												</SearchableSelect>
											</FormField>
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
									title={m.create_site_details_title()}
									description={m.create_site_nginx_details_desc()}
								>
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text('name', m.github_field_website_name())}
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
												{m.create_site_regenerate_identity()}
											</Button>
										</div>
										{text('title', m.create_site_title_label())}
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
													{m.create_site_summary_title()}
												</h2>
												<p className="text-xs text-muted-foreground">
													{m.create_site_summary_nginx_sub()}
												</p>
											</div>
										</div>
										<dl className="divide-y divide-border text-xs">
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">Domain</dt>
												<dd className="min-w-0 truncate font-mono font-medium text-foreground">
													{values.hostname || m.create_site_not_set_yet()}
												</dd>
											</div>
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">
													{m.github_server_label()}
												</dt>
												<dd className="truncate font-medium text-foreground">
													{selectedServer
														? selectedServer.server.name
														: m.create_site_choose_a_server()}
												</dd>
											</div>
											{selectedProject && (
												<div className="flex items-center justify-between gap-3 py-2">
													<dt className="text-muted-foreground">
														{m.project_picker_label()}
													</dt>
													<dd className="truncate text-foreground">
														{selectedProject.name}
													</dd>
												</div>
											)}
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">
													{m.create_site_col_runtime()}
												</dt>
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
												? m.create_site_queuing()
												: m.create_site_provision_nginx()}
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
			<PageHeader title={m.create_site_wp_title()} description={m.create_site_wp_desc()}>
				<Button
					type="button"
					variant="outline"
					onClick={allWebsiteTypes}
					disabled={create.isPending}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					{m.github_all_website_types()}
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
								title={m.create_site_domain_hosting_title()}
								description={m.create_site_wp_domain_desc()}
							>
								<div className="space-y-4">
									<div className="space-y-2">
										{text(
											'hostname',
											m.github_field_primary_hostname(),
											'text',
											true,
											defaultDomain
												? m.create_site_hostname_placeholder_sub({
														domain: defaultDomain,
													})
												: m.create_site_hostname_placeholder_wp(),
										)}
										{defaultDomain ? (
											<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
												<span>
													{m.create_site_default_domain({
														domain: defaultDomain,
													})}
												</span>
												<Button
													type="button"
													variant="outline"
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
													className="h-auto px-2 py-0.5 font-mono text-xs"
												>
													{m.create_site_new_subdomain()}
												</Button>
											</div>
										) : (
											!values.hostname &&
											values.name && (
												<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
													<span>
														{m.create_site_quick_local_domain()}
													</span>
													<Button
														type="button"
														variant="outline"
														onClick={() => {
															hostnameTouched.current = true;
															setValues((prev) => ({
																...prev,
																hostname: `${prev.name}.localhost`,
															}));
														}}
														className="h-auto px-2 py-0.5 font-mono text-xs"
													>
														{m.create_site_use_local_domain({
															name: values.name,
														})}
													</Button>
												</div>
											)
										)}
									</div>

									<div className="space-y-2">
										<FormField label={m.github_server_label()}>
											<SearchableSelect
												aria-label={m.github_server_label()}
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
														? m.github_loading_servers()
														: m.github_choose_server()}
												</option>
												{servers.map(({ server }) => (
													<option key={server.id} value={server.id}>
														{server.name}
													</option>
												))}
											</SearchableSelect>
										</FormField>
										{selectedServer && (
											<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
												<ServerIcon size={13} aria-hidden="true" />
												<span className="font-mono text-foreground">
													{selectedServer.server.hostname}
												</span>
												{selectedServer.server.isLocal && (
													<span className="inline-flex items-center rounded-full border border-primary/20 bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">
														{m.projects_local_badge()}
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
											<FormField label={m.create_site_db_instance()}>
												<SearchableSelect
													aria-label={m.create_site_db_instance()}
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
															? m.create_site_loading_mariadb()
															: serverMariaDbInstances.length
																? m.create_site_select_mariadb()
																: m.create_site_no_mariadb()}
													</option>
													{serverMariaDbInstances.map((inst) => (
														<option key={inst.id} value={inst.id}>
															{inst.name} · MariaDB {inst.version} (
															{inst.observedState})
														</option>
													))}
												</SearchableSelect>
											</FormField>
											{!dbInstances.isLoading &&
												serverMariaDbInstances.length === 0 && (
													<p className="text-xs text-muted-foreground">
														{m.create_site_mariadb_required()}{' '}
														<NavLink
															href="/databases/instances/new"
															className="text-accent-text underline"
														>
															{m.create_site_deploy_mariadb()}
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
												? m.create_site_hide_dev_alias()
												: m.create_site_add_dev_alias()}
										</Button>
										{(showAlias || Boolean(values.developmentHostname)) &&
											text(
												'developmentHostname',
												m.create_site_dev_hostname(),
												'text',
												false,
												'dev.mysite.localhost',
											)}
										<p className="text-xs text-muted-foreground">
											{m.create_site_local_http_note()}
										</p>
									</div>
								</div>
							</Card>

							<Card
								title={m.create_site_details_title()}
								description={m.create_site_wp_details_desc()}
							>
								<div className="space-y-4">
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text('name', m.github_field_website_name())}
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
												{m.create_site_regenerate_identity()}
											</Button>
										</div>
										{text('title', m.create_site_title_label())}
									</div>
									<div className="grid gap-4 sm:grid-cols-2">
										<FormField label={m.create_site_language_label()}>
											<SearchableSelect
												aria-label={m.create_site_language_label()}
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
										</FormField>
										{text(
											'description',
											m.fleet_new_group_desc(),
											'text',
											false,
											m.create_site_description_placeholder(),
										)}
									</div>
								</div>
							</Card>

							<Card
								title={m.create_site_wp_admin_title()}
								description={m.create_site_wp_admin_desc()}
							>
								<div className="space-y-4">
									<div className="grid gap-4 sm:grid-cols-2">
										<div className="space-y-1.5">
											{text(
												'adminUsername',
												m.create_site_wp_admin_title(),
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
												{m.create_site_new_username()}
											</Button>
										</div>
										{text('adminEmail', m.create_site_admin_email(), 'email')}
									</div>

									<div className="space-y-2 border-t border-border pt-3">
										<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
											<span className="text-muted-foreground">
												{m.create_site_password_policy()}
											</span>
											<span
												className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
													passwordStrong
														? 'bg-success-surface text-success'
														: 'bg-warning-surface text-warning'
												}`}
											>
												{passwordStrong
													? m.create_site_password_strong({
															length: passwordLength,
														})
													: m.create_site_password_short({
															length: passwordLength,
														})}
											</span>
										</div>
										<div className="space-y-2 text-sm">
											<label htmlFor="wp-admin-password" className="block">
												{m.create_site_admin_password()}
											</label>
											<div
												className="relative"
												data-testid="wp-password-field"
											>
												<Input
													id="wp-admin-password"
													className={`${INPUT_CLASS} pr-28 font-mono`}
													type={showPassword ? 'text' : 'password'}
													required
													minLength={16}
													maxLength={128}
													autoComplete="new-password"
													value={values.adminPassword}
													onChange={(e) => {
														setValues((prev) => ({
															...prev,
															adminPassword: e.target.value,
														}));
													}}
												/>
												<div className="absolute inset-y-1 right-1 flex items-center gap-0.5">
													<Button
														type="button"
														variant="ghost"
														size="icon"
														aria-label={
															showPassword
																? m.create_site_hide_password()
																: m.create_site_show_password()
														}
														title={
															showPassword
																? m.create_site_hide_password()
																: m.create_site_show_password()
														}
														onClick={() =>
															setShowPassword((prev) => !prev)
														}
														className="size-7 text-muted-foreground hover:text-foreground"
													>
														<PasswordVisibilityIcon
															visible={showPassword}
														/>
													</Button>
													<CopyButton
														value={values.adminPassword}
														label={m.create_site_copy_password()}
														copiedLabel={m.create_site_password_copied()}
														variant="ghost"
														size="icon"
														className="size-7 text-muted-foreground hover:text-foreground"
													/>
													<Button
														type="button"
														variant="ghost"
														size="icon"
														aria-label={m.create_site_regen_password()}
														title={m.create_site_regen_password()}
														onClick={() => {
															setValues((prev) => ({
																...prev,
																adminPassword:
																	generateWordPressPassword(),
															}));
														}}
														className="size-7 text-muted-foreground hover:text-foreground"
													>
														<RefreshCw size={15} aria-hidden="true" />
													</Button>
												</div>
											</div>
										</div>
										<p className="text-xs text-muted-foreground">
											{m.create_site_password_api_note()}
										</p>
									</div>
								</div>
							</Card>

							<Card>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-1">
										<h2 className="font-heading text-base font-semibold">
											{m.create_site_hosting_php_title()}
										</h2>
										<p className="text-xs text-muted-foreground">
											{m.create_site_hosting_php_summary({
												php: runtime.php.version,
												opcache: runtime.php.opcache
													? m.create_site_opcache_on()
													: m.create_site_opcache_off(),
												memory: runtime.memory_mib,
												cpu: runtime.cpu_cores,
												restart: runtime.restart_policy,
											})}
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										aria-expanded={showResources}
										onClick={() => setShowResources((prev) => !prev)}
									>
										{showResources
											? m.create_site_hide_settings()
											: m.create_site_customize()}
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
													? m.php_overrides_project()
													: m.php_overrides_global())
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
												{m.create_site_summary_title()}
											</h2>
											<p className="text-xs text-muted-foreground">
												{m.create_site_summary_wp_sub()}
											</p>
										</div>
									</div>

									<dl className="divide-y divide-border text-xs">
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">Domain</dt>
											<dd className="min-w-0 truncate font-mono font-medium text-foreground">
												{values.hostname || m.create_site_not_set_yet()}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.github_server_label()}
											</dt>
											<dd className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
												<span className="truncate">
													{selectedServer
														? selectedServer.server.name
														: m.create_site_choose_a_server()}
												</span>
												{selectedServer?.server.isLocal && (
													<span className="shrink-0 rounded-full border border-primary/20 bg-accent px-1.5 py-0.2 text-[10px] font-medium text-accent-foreground">
														{m.projects_local_badge()}
													</span>
												)}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.create_site_col_database()}
											</dt>
											<dd className="min-w-0 truncate text-foreground">
												{selectedDatabaseInstance
													? `${selectedDatabaseInstance.name} (${selectedDatabaseInstance.observedState})`
													: m.create_site_not_selected()}
											</dd>
										</div>
										{selectedProject && (
											<div className="flex items-center justify-between gap-3 py-2">
												<dt className="text-muted-foreground">
													{m.project_picker_label()}
												</dt>
												<dd className="min-w-0 truncate text-foreground">
													{selectedProject.name}
												</dd>
											</div>
										)}
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.create_site_col_slug()}
											</dt>
											<dd className="min-w-0 truncate font-mono text-foreground">
												{values.name || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.create_site_col_admin_user()}
											</dt>
											<dd className="min-w-0 truncate font-mono text-foreground">
												{values.adminUsername || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.create_site_col_admin_email()}
											</dt>
											<dd className="min-w-0 truncate text-foreground">
												{values.adminEmail || '—'}
											</dd>
										</div>
										<div className="flex items-center justify-between gap-3 py-2">
											<dt className="text-muted-foreground">
												{m.create_site_col_stack()}
											</dt>
											<dd className="text-foreground">
												PHP {runtime.php.version} · {runtime.memory_mib} MiB
											</dd>
										</div>
									</dl>

									<div className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
										<p className="font-medium text-foreground">
											{m.create_site_included_auto()}
										</p>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>{m.create_site_included_volume()}</span>
										</div>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>{m.create_site_included_db()}</span>
										</div>
										<div className="flex items-center gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="shrink-0 text-success"
											/>
											<span>{m.create_site_included_route()}</span>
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
											? m.create_site_queuing()
											: m.create_site_provision_wp()}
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
