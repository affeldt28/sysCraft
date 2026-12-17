import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useRef, useState } from 'react';
import { ScopedAccessCard } from '@/components/scoped-access-card';
import {
	Badge,
	Card,
	DataTable,
	FormField,
	INPUT_CLASS,
	NavLink,
	PageHeader,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Box, Check, Globe, Plus, Server as ServerIcon } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { getInfrastructure } from '@/lib/infrastructure.functions';
import {
	createProject,
	deleteProject,
	getProject,
	getProjects,
	updateProject,
} from '@/lib/projects.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import { m } from '@/paraglide/messages';

import { PhpDefault } from './php-management';

function serviceLabel(type: string): string {
	switch (type) {
		case 'default-nginx':
			return m.projects_service_default_nginx();
		case 'wordpress':
			return m.nav_wordpress();
		case 'github-static':
			return m.nav_github_static();
		case 'github-compose':
			return m.nav_github_compose();
		case 'git-static':
			return m.projects_service_git_static();
		case 'git-docker':
			return m.projects_service_git_docker();
		default:
			return type;
	}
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
			<PageHeader title={m.nav_projects()} description={m.projects_desc()}>
				<Button asChild>
					<NavLink href="/projects/new">
						<Plus size={14} aria-hidden="true" />
						{m.project_picker_new()}
					</NavLink>
				</Button>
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
				searchLabel={m.projects_search()}
				empty={m.projects_empty()}
				columns={[
					{
						key: 'name',
						label: m.project_picker_label(),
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
						label: m.nav_domains(),
						value: (row) => row.domainCount,
						render: (row) => (
							<div className="space-y-1">
								<span className="inline-flex items-center gap-1 font-medium tabular-nums text-foreground">
									<Globe size={13} aria-hidden="true" />
									{row.domainCount === 1
										? m.projects_domains_one({ count: row.domainCount })
										: m.projects_domains_other({ count: row.domainCount })}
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
						label: m.projects_col_default_server(),
						value: (row) => row.serverName ?? row.serverId,
						render: (row) => (
							<span className="inline-flex items-center gap-1.5 text-sm">
								<ServerIcon
									size={13}
									aria-hidden="true"
									className="text-muted-foreground"
								/>
								{row.serverName ?? m.projects_unknown_server()}
							</span>
						),
					},
					{
						key: 'status',
						label: 'Status',
						value: (row) => translateStatus(row.status),
						render: (row) => (
							<Badge status={row.status === 'active' ? 'Active' : row.status} />
						),
					},
					{
						key: 'open',
						label: m.packages_col_manage(),
						value: (row) => row.id,
						render: (row) => (
							<NavLink
								href={`/projects/${row.id}`}
								className="text-xs font-medium text-accent-text hover:underline"
							>
								{m.projects_open()}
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
				title={m.project_picker_create_title()}
				description={m.projects_create_desc()}
			>
				<Button asChild variant="outline">
					<NavLink href="/projects">
						<ArrowLeft size={14} aria-hidden="true" />
						{m.projects_all_projects()}
					</NavLink>
				</Button>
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
								title={m.projects_workspace_title()}
								description={m.projects_workspace_desc()}
							>
								<div className="space-y-4">
									<FormField label={m.project_picker_name()}>
										<Input
											className={INPUT_CLASS}
											required
											value={name}
											onChange={(e) => setName(e.target.value)}
											placeholder={m.projects_name_placeholder()}
										/>
									</FormField>

									<FormField label={m.projects_description_optional()}>
										<Input
											className={INPUT_CLASS}
											value={description}
											onChange={(e) => setDescription(e.target.value)}
											placeholder={m.projects_description_placeholder()}
										/>
									</FormField>

									<div className="space-y-2">
										<FormField label={m.projects_col_default_server()}>
											<SearchableSelect
												aria-label={m.projects_col_default_server()}
												value={effectiveServerId}
												required
												onChange={(e) => {
													serverTouched.current = true;
													setServerId(e.target.value);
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
												{m.projects_summary_title()}
											</h2>
											<p className="text-xs text-muted-foreground">
												{m.projects_summary_subtitle()}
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
											<span>{m.projects_summary_check_1()}</span>
										</div>
										<div className="flex items-start gap-2">
											<Check
												size={13}
												aria-hidden="true"
												className="mt-0.5 shrink-0 text-success"
											/>
											<span>{m.projects_summary_check_2()}</span>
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
										{create.isPending
											? m.project_picker_creating()
											: m.project_picker_create_title()}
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

	const project = query.data;
	if (query.isLoading && !project) {
		return <p className="text-sm text-muted-foreground">{m.projects_loading()}</p>;
	}
	if (!project) {
		return (
			<Card title={m.projects_unavailable_title()}>
				<p role="alert" className="text-sm text-destructive">
					{query.error?.message ?? m.projects_unavailable_fallback()}
				</p>
			</Card>
		);
	}

	return (
		<>
			<PageHeader
				title={project.name}
				description={m.projects_detail_subtitle({
					slug: project.slug,
					server: project.serverName ?? project.serverId,
					domains:
						project.domainCount === 1
							? m.projects_domains_one({ count: project.domainCount })
							: m.projects_domains_other({ count: project.domainCount }),
				})}
			>
				<div className="flex flex-wrap gap-2">
					<Button asChild variant="outline">
						<NavLink href="/projects">
							<ArrowLeft size={14} aria-hidden="true" />
							{m.projects_all_projects()}
						</NavLink>
					</Button>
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
						{project.status === 'active' ? m.projects_suspend() : m.projects_activate()}
					</Button>
					<Button
						type="button"
						onClick={() =>
							void navigate({
								to: '/websites/new',
								search: { projectId: project.id },
							})
						}
					>
						<Plus size={14} aria-hidden="true" />
						{m.projects_add_domain_deploy()}
					</Button>
				</div>
			</PageHeader>

			<div className="space-y-6">
				<Card
					title={m.projects_domains_services_title()}
					description={m.projects_domains_services_desc()}
				>
					<DataTable
						rows={project.websites}
						searchLabel={m.projects_search_domains()}
						empty={m.projects_domains_empty()}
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
								label: m.projects_col_service(),
								value: (site) => serviceLabel(site.type),
								render: (site) => (
									<span className="inline-flex items-center rounded border border-border bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground">
										{serviceLabel(site.type)}
									</span>
								),
							},
							{
								key: 'server',
								label: m.github_server_label(),
								value: (site) => site.serverName ?? site.serverId,
								render: (site) => site.serverName ?? site.serverId,
							},
							{
								key: 'status',
								label: 'Status',
								value: (site) =>
									`${translateStatus(site.observedState)} ${translateStatus(site.provisioningStatus)}`,
								render: (site) => <Badge status={site.observedState} />,
							},
							{
								key: 'manage',
								label: m.packages_col_manage(),
								value: (site) => site.id,
								render: (site) => (
									<NavLink
										href={`/websites/${site.id}`}
										className="text-xs font-medium text-accent-text hover:underline"
									>
										{m.projects_open_website()}
									</NavLink>
								),
							},
						]}
					/>
				</Card>

				<PhpDefault project={project} />

				<ScopedAccessCard scopeType="project" targetId={project.id} />

				<Card
					title={m.projects_settings_title()}
					description={project.description || m.projects_settings_default_desc()}
				>
					<div className="flex flex-wrap items-center justify-between gap-4">
						<div className="space-y-1 text-xs text-muted-foreground">
							<p>
								{m.projects_status_prefix()}
								<span className="font-medium text-foreground">
									{translateStatus(project.status)}
								</span>
							</p>
							{project.domainCount > 0 && (
								<p>
									{project.domainCount === 1
										? m.projects_remove_domains_warning_one({
												count: project.domainCount,
											})
										: m.projects_remove_domains_warning_other({
												count: project.domainCount,
											})}
								</p>
							)}
						</div>
						<Button
							type="button"
							variant="outline"
							disabled={remove.isPending || project.domainCount > 0}
							onClick={() => remove.mutate()}
						>
							{remove.isPending ? m.projects_deleting() : m.projects_delete()}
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
