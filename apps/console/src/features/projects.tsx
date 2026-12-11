import type { WebsiteRuntime } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Card, DataTable, NavLink, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Box, Check, Globe, Plus, Server as ServerIcon } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { getInfrastructure, getPreferences } from '@/lib/infrastructure.functions';
import {
	createProject,
	deleteProject,
	getProject,
	getProjects,
	updateProject,
} from '@/lib/projects.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import { generateDefaultHostname } from '@/lib/website-defaults';
import { addWebsite } from '@/lib/websites.functions';

const inputClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

const defaultNginxRuntime: WebsiteRuntime = {
	type: 'default-nginx',
	version_policy: 'stable',
	php: { version: '8.4', memory_mib: 128, upload_mib: 64, execution_seconds: 60, opcache: true },
	cpu_cores: 0.5,
	memory_mib: 256,
	restart_policy: 'unless-stopped',
};

type DomainServiceType =
	| 'default-nginx'
	| 'wordpress'
	| 'github-static'
	| 'github-compose'
	| 'git-repo';

const DOMAIN_SERVICE_OPTIONS: ReadonlyArray<{
	id: DomainServiceType;
	label: string;
	badge: string;
	description: string;
}> = [
	{
		id: 'default-nginx',
		label: 'Default Nginx site',
		badge: 'Default',
		description: 'Deploy an isolated Nginx welcome page immediately upon domain creation.',
	},
	{
		id: 'wordpress',
		label: 'WordPress',
		badge: 'CMS',
		description: 'Managed PHP 8.4 + MariaDB WordPress site inside this project.',
	},
	{
		id: 'github-static',
		label: 'GitHub · Static build',
		badge: 'Static',
		description: 'Build and publish a static frontend from a connected GitHub repo.',
	},
	{
		id: 'github-compose',
		label: 'GitHub · Docker Compose',
		badge: 'Containers',
		description: 'Run a multi-container Compose stack from a GitHub repository.',
	},
	{
		id: 'git-repo',
		label: 'Git Repository',
		badge: 'HTTPS / SSH',
		description: 'Deploy any HTTPS/SSH Git repository with static or Dockerfile build.',
	},
];

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}

function serviceLabel(type: string): string {
	switch (type) {
		case 'default-nginx':
			return 'Default Nginx';
		case 'wordpress':
			return 'WordPress';
		case 'github-static':
			return 'GitHub Static';
		case 'github-compose':
			return 'GitHub Compose';
		case 'git-static':
			return 'Git Static';
		case 'git-docker':
			return 'Git Docker';
		default:
			return type;
	}
}

function sanitizeSiteNameFromDomain(domain: string): string {
	const cleaned = domain
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9.-]+/g, '-')
		.replace(/^\.+|\.+$/g, '');
	return cleaned.slice(0, 80) || 'nginx-site';
}

export function ProjectsList() {
	const query = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
		refetchInterval: 15000,
	});
	const projects = query.data ?? [];

	return (
		<>
			<PageHeader
				title="Projects"
				description="Create hosting subscriptions with or without an upfront domain, then deploy websites and apps onto attached domains."
			>
				<NavLink href="/projects/new">
					<Button type="button">
						<Plus size={14} aria-hidden="true" />
						New project
					</Button>
				</NavLink>
			</PageHeader>

			{query.error && (
				<p
					role="alert"
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2 text-xs text-destructive"
				>
					{query.error.message}
				</p>
			)}

			<DataTable
				rows={projects}
				searchLabel="Search projects"
				empty="No projects yet. Create a project first — domains can be attached anytime."
				columns={[
					{
						key: 'name',
						label: 'Project',
						value: (row) => `${row.name} ${row.slug}`,
						render: (row) => (
							<div className="min-w-0 space-y-0.5">
								<NavLink
									href={`/projects/${row.id}`}
									className="font-medium text-foreground hover:text-accent-text hover:underline"
								>
									{row.name}
								</NavLink>
								<p className="truncate font-mono text-xs text-muted-foreground">
									{row.slug}
								</p>
							</div>
						),
					},
					{
						key: 'domains',
						label: 'Domains',
						value: (row) => row.domainCount,
						render: (row) => (
							<div className="space-y-1">
								<span className="inline-flex items-center gap-1 font-medium tabular-nums text-foreground">
									<Globe size={13} aria-hidden="true" />
									{row.domainCount} {row.domainCount === 1 ? 'domain' : 'domains'}
								</span>
								{row.websites.length > 0 && (
									<p className="truncate font-mono text-xs text-muted-foreground">
										{row.websites
											.slice(0, 2)
											.map((site) => site.primaryDomain)
											.join(', ')}
										{row.websites.length > 2
											? ` +${row.websites.length - 2}`
											: ''}
									</p>
								)}
							</div>
						),
					},
					{
						key: 'server',
						label: 'Default server',
						value: (row) => row.serverName ?? row.serverId,
						render: (row) => (
							<span className="inline-flex items-center gap-1.5 text-sm">
								<ServerIcon
									size={13}
									aria-hidden="true"
									className="text-muted-foreground"
								/>
								{row.serverName ?? 'Unknown server'}
							</span>
						),
					},
					{
						key: 'status',
						label: 'Status',
						value: (row) => row.status,
						render: (row) => (
							<Badge status={row.status === 'active' ? 'Running' : 'Pending'} />
						),
					},
					{
						key: 'open',
						label: 'Manage',
						value: (row) => row.id,
						render: (row) => (
							<NavLink
								href={`/projects/${row.id}`}
								className="text-xs font-medium text-accent-text hover:underline"
							>
								Open project
							</NavLink>
						),
					},
				]}
			/>
		</>
	);
}

export function CreateProjectPage() {
	const navigate = useNavigate();
	const cache = useQueryClient();
	const serverTouched = useRef(false);
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const servers = hosts.data?.servers ?? [];
	const defaultServerId = useMemo(() => selectDefaultServerId(servers), [servers]);

	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [serverId, setServerId] = useState('');
	const effectiveServerId = serverTouched.current ? serverId : serverId || defaultServerId;
	const selectedServer = servers.find(({ server }) => server.id === effectiveServerId) ?? null;

	const create = useMutation({
		mutationFn: async () =>
			unwrap(
				await createProject({
					data: {
						name,
						description,
						serverId: effectiveServerId,
					},
				}),
			),
		onSuccess: async (project) => {
			await cache.invalidateQueries({ queryKey: ['projects'] });
			await navigate({ to: '/projects/$projectId', params: { projectId: project.id } });
		},
	});

	return (
		<>
			<PageHeader
				title="Create project"
				description="Set up a hosting project subscription first — no upfront domain is required."
			>
				<NavLink href="/projects">
					<Button type="button" variant="outline">
						<ArrowLeft size={14} aria-hidden="true" />
						All projects
					</Button>
				</NavLink>
			</PageHeader>

			<form
				onSubmit={(e) => {
					e.preventDefault();
					create.mutate();
				}}
			>
				<fieldset disabled={create.isPending}>
					<div className="grid items-start gap-6 lg:grid-cols-12">
						<div className="space-y-5 lg:col-span-8">
							<Card
								title="Project workspace"
								description="Group websites, apps, and domains under a shared subscription workspace."
							>
								<div className="space-y-4">
									<Field label="Project name">
										<Input
											className={inputClass}
											required
											value={name}
											onChange={(e) => setName(e.target.value)}
											placeholder="Acme Client Portal"
										/>
									</Field>

									<Field label="Description (optional)">
										<Input
											className={inputClass}
											value={description}
											onChange={(e) => setDescription(e.target.value)}
											placeholder="Production & staging websites for Acme"
										/>
									</Field>

									<div className="space-y-2">
										<Field label="Default server">
											<SearchableSelect
												aria-label="Default server"
												value={effectiveServerId}
												required
												onChange={(e) => {
													serverTouched.current = true;
													setServerId(e.target.value);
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
									</div>
								</div>
							</Card>
						</div>

						<div className="lg:col-span-4 lg:sticky lg:top-6">
							<Card>
								<div className="space-y-4">
									<div className="flex items-center gap-3 border-b border-border pb-3">
										<div
											aria-hidden="true"
											className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-accent text-accent-foreground"
										>
											<Box size={18} />
										</div>
										<div>
											<h2 className="font-heading text-base font-semibold">
												Subscription summary
											</h2>
											<p className="text-xs text-muted-foreground">
												Domains can be added after creation
											</p>
										</div>
									</div>

									<div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
										<div className="flex items-start gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="mt-0.5 shrink-0 text-success"
											/>
											<span>No domain required to create the project.</span>
										</div>
										<div className="flex items-start gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="mt-0.5 shrink-0 text-success"
											/>
											<span>
												Adding a domain deploys a default Nginx site
												immediately, or lets you pick WordPress, GitHub, or
												Git.
											</span>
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
										disabled={!name.trim() || !effectiveServerId}
									>
										{create.isPending ? 'Creating project…' : 'Create project'}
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

export function ProjectDetailPage({ id }: { id: string }) {
	const navigate = useNavigate();
	const cache = useQueryClient();
	const query = useQuery({
		queryKey: ['project', id],
		queryFn: async () => unwrap(await getProject({ data: id })),
		refetchInterval: 10000,
	});
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const preferencesQuery = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});

	const domainTouched = useRef(false);
	const [serviceType, setServiceType] = useState<DomainServiceType>('default-nginx');
	const [domainName, setDomainName] = useState('');
	const [domainServerId, setDomainServerId] = useState('');
	const [siteTitle, setSiteTitle] = useState('');
	const [lastAddedMessage, setLastAddedMessage] = useState<string | null>(null);
	const [addKey, setAddKey] = useState(() => crypto.randomUUID());

	const project = query.data;
	const targetServerId = domainServerId || project?.serverId || '';
	const defaultDomain = preferencesQuery.data?.defaultDomain?.trim() ?? '';

	useEffect(() => {
		if (!defaultDomain || domainTouched.current || domainName) return;
		setDomainName(generateDefaultHostname(defaultDomain));
	}, [defaultDomain, domainName]);

	const deployDefaultDomain = useMutation({
		mutationFn: async () => {
			const cleanDomain = domainName.trim().toLowerCase();
			const derivedName = sanitizeSiteNameFromDomain(cleanDomain);
			return unwrap(
				await addWebsite({
					data: {
						idempotencyKey: addKey,
						name: derivedName,
						title: siteTitle.trim() || cleanDomain,
						description: project ? `Project domain for ${project.name}` : '',
						serverId: targetServerId,
						projectId: id,
						hostname: cleanDomain,
						language: 'en_US',
						runtime: defaultNginxRuntime,
					},
				}),
			);
		},
		onSuccess: async (site) => {
			setLastAddedMessage(
				`Queued default Nginx site for ${site.primaryDomain} (${site.name}).`,
			);
			domainTouched.current = false;
			setDomainName(defaultDomain ? generateDefaultHostname(defaultDomain) : '');
			setSiteTitle('');
			setAddKey(crypto.randomUUID());
			await Promise.all([
				cache.invalidateQueries({ queryKey: ['project', id] }),
				cache.invalidateQueries({ queryKey: ['projects'] }),
				cache.invalidateQueries({ queryKey: ['websites'] }),
			]);
		},
	});

	const toggleStatus = useMutation({
		mutationFn: async (nextStatus: 'active' | 'suspended') =>
			unwrap(await updateProject({ data: { id, status: nextStatus } })),
		onSuccess: async () => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: ['project', id] }),
				cache.invalidateQueries({ queryKey: ['projects'] }),
			]);
		},
	});

	const remove = useMutation({
		mutationFn: async () => unwrap(await deleteProject({ data: id })),
		onSuccess: async () => {
			await cache.invalidateQueries({ queryKey: ['projects'] });
			await navigate({ to: '/projects' });
		},
	});

	if (query.isLoading && !project) {
		return <p className="text-sm text-muted-foreground">Loading project…</p>;
	}
	if (!project) {
		return (
			<Card title="Project unavailable">
				<p role="alert" className="text-sm text-destructive">
					{query.error?.message ?? 'Project could not be loaded.'}
				</p>
			</Card>
		);
	}

	const handleServiceContinue = () => {
		if (serviceType === 'git-repo') {
			void navigate({ to: '/deployments', search: { projectId: project.id } });
			return;
		}
		if (serviceType !== 'default-nginx') {
			void navigate({
				to: '/websites/new',
				search: { projectId: project.id, type: serviceType },
			});
		}
	};

	return (
		<>
			<PageHeader
				title={project.name}
				description={`${project.slug} · Default server: ${project.serverName ?? project.serverId} · ${project.domainCount} ${project.domainCount === 1 ? 'domain' : 'domains'}`}
			>
				<div className="flex flex-wrap gap-2">
					<NavLink href="/projects">
						<Button type="button" variant="outline">
							<ArrowLeft size={14} aria-hidden="true" />
							All projects
						</Button>
					</NavLink>
					<Button
						type="button"
						variant="outline"
						disabled={toggleStatus.isPending}
						onClick={() =>
							toggleStatus.mutate(
								project.status === 'active' ? 'suspended' : 'active',
							)
						}
					>
						{project.status === 'active' ? 'Suspend project' : 'Activate project'}
					</Button>
				</div>
			</PageHeader>

			<div className="space-y-6">
				<Card
					title="Add domain & deploy service"
					description="Select what should be deployed to the new domain. New domains default to a ready-to-serve Nginx welcome site."
				>
					<div className="space-y-5">
						<div
							role="radiogroup"
							aria-label="Domain service"
							className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5"
						>
							{DOMAIN_SERVICE_OPTIONS.map((option) => {
								const selected = serviceType === option.id;
								return (
									<button
										key={option.id}
										type="button"
										role="radio"
										aria-checked={selected}
										onClick={() => {
											setServiceType(option.id);
											setLastAddedMessage(null);
										}}
										className={`flex cursor-pointer flex-col justify-between rounded-lg border p-3.5 text-left transition-colors ${
											selected
												? 'border-primary bg-accent/60 ring-1 ring-primary/35'
												: 'border-border bg-background hover:border-primary/40 hover:bg-muted/30'
										}`}
									>
										<div className="space-y-1.5">
											<div className="flex items-center justify-between gap-2">
												<span className="font-heading text-sm font-semibold text-foreground">
													{option.label}
												</span>
												<span
													className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium ${
														selected
															? 'bg-primary text-primary-foreground'
															: 'bg-muted text-muted-foreground'
													}`}
												>
													{option.badge}
												</span>
											</div>
											<p className="text-xs leading-relaxed text-muted-foreground">
												{option.description}
											</p>
										</div>
									</button>
								);
							})}
						</div>

						{serviceType === 'default-nginx' ? (
							<form
								onSubmit={(e) => {
									e.preventDefault();
									deployDefaultDomain.mutate();
								}}
								className="rounded-lg border border-border bg-muted/25 p-4"
							>
								<div className="grid gap-4 md:grid-cols-12 md:items-end">
									<div className="md:col-span-5">
										<Field label="Domain name">
											<Input
												className={inputClass}
												required
												value={domainName}
												onChange={(e) => {
													domainTouched.current = true;
													setDomainName(e.target.value);
												}}
												placeholder={
													defaultDomain
														? `subdomain.${defaultDomain}`
														: 'example.com or app.localhost'
												}
											/>
										</Field>
									</div>
									<div className="md:col-span-3">
										<Field label="Site title (optional)">
											<Input
												className={inputClass}
												value={siteTitle}
												onChange={(e) => setSiteTitle(e.target.value)}
												placeholder="Landing page"
											/>
										</Field>
									</div>
									<div className="md:col-span-2">
										<Field label="Server">
											<SearchableSelect
												aria-label="Target server"
												value={targetServerId}
												onChange={(e) => setDomainServerId(e.target.value)}
											>
												{(hosts.data?.servers ?? []).map(({ server }) => (
													<option key={server.id} value={server.id}>
														{server.name}
													</option>
												))}
											</SearchableSelect>
										</Field>
									</div>
									<div className="md:col-span-2">
										<Button
											type="submit"
											className="w-full"
											disabled={
												deployDefaultDomain.isPending ||
												!domainName.trim() ||
												!targetServerId
											}
										>
											{deployDefaultDomain.isPending
												? 'Deploying…'
												: 'Add domain'}
										</Button>
									</div>
								</div>
								{defaultDomain && (
									<div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
										<span>Default domain: {defaultDomain}</span>
										<button
											type="button"
											onClick={() => {
												domainTouched.current = false;
												setDomainName(
													generateDefaultHostname(defaultDomain),
												);
											}}
											className="cursor-pointer rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground transition-colors hover:border-primary/50 hover:bg-muted"
										>
											New subdomain
										</button>
									</div>
								)}
								{deployDefaultDomain.error && (
									<p role="alert" className="mt-3 text-xs text-destructive">
										{deployDefaultDomain.error.message}
									</p>
								)}
								{lastAddedMessage && (
									<p className="mt-3 text-xs font-medium text-success">
										{lastAddedMessage}
									</p>
								)}
							</form>
						) : (
							<div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-muted/25 p-4">
								<div className="space-y-1 text-sm">
									<p className="font-medium text-foreground">
										Configure{' '}
										{
											DOMAIN_SERVICE_OPTIONS.find(
												(opt) => opt.id === serviceType,
											)?.label
										}{' '}
										for this project
									</p>
									<p className="text-xs text-muted-foreground">
										Opens the guided deployment flow with{' '}
										<span className="font-medium text-foreground">
											{project.name}
										</span>{' '}
										pre-selected.
									</p>
								</div>
								<Button type="button" onClick={handleServiceContinue}>
									Continue with{' '}
									{
										DOMAIN_SERVICE_OPTIONS.find((opt) => opt.id === serviceType)
											?.label
									}
								</Button>
							</div>
						)}
					</div>
				</Card>

				<Card
					title="Domains & services"
					description="Every domain and website attached to this project workspace."
				>
					<DataTable
						rows={project.websites}
						searchLabel="Search project domains"
						empty="No domains added to this project yet. Add one above to deploy a default Nginx site or choose an app stack."
						columns={[
							{
								key: 'domain',
								label: 'Domain',
								value: (site) => `${site.primaryDomain} ${site.name}`,
								render: (site) => (
									<div className="space-y-0.5">
										<NavLink
											href={`/websites/${site.id}`}
											className="font-mono text-sm font-medium text-foreground hover:text-accent-text hover:underline"
										>
											{site.primaryDomain}
										</NavLink>
										<p className="text-xs text-muted-foreground">{site.name}</p>
									</div>
								),
							},
							{
								key: 'service',
								label: 'Service',
								value: (site) => site.type,
								render: (site) => (
									<span className="inline-flex items-center rounded border border-border bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground">
										{serviceLabel(site.type)}
									</span>
								),
							},
							{
								key: 'server',
								label: 'Server',
								value: (site) => site.serverName ?? site.serverId,
								render: (site) => site.serverName ?? site.serverId,
							},
							{
								key: 'status',
								label: 'Status',
								value: (site) => `${site.observedState} ${site.provisioningStatus}`,
								render: (site) => <Badge status={site.observedState} />,
							},
							{
								key: 'manage',
								label: 'Manage',
								value: (site) => site.id,
								render: (site) => (
									<NavLink
										href={`/websites/${site.id}`}
										className="text-xs font-medium text-accent-text hover:underline"
									>
										Open website
									</NavLink>
								),
							},
						]}
					/>
				</Card>

				<Card
					title="Project settings"
					description={
						project.description || 'Workspace status and safe project removal.'
					}
				>
					<div className="flex flex-wrap items-center justify-between gap-4">
						<div className="space-y-1 text-xs text-muted-foreground">
							<p>
								Status:{' '}
								<span className="font-medium text-foreground">
									{project.status}
								</span>
							</p>
							{project.domainCount > 0 && (
								<p>
									Remove or delete all {project.domainCount} attached{' '}
									{project.domainCount === 1 ? 'domain' : 'domains'} before
									deleting this project.
								</p>
							)}
						</div>
						<Button
							type="button"
							variant="outline"
							disabled={remove.isPending || project.domainCount > 0}
							onClick={() => remove.mutate()}
						>
							{remove.isPending ? 'Deleting…' : 'Delete project'}
						</Button>
					</div>
					{remove.error && (
						<p role="alert" className="mt-3 text-xs text-destructive">
							{remove.error.message}
						</p>
					)}
				</Card>
			</div>
		</>
	);
}
