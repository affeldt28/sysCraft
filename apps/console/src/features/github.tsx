import type { WebsiteRuntime } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { ArrowLeft } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	createGithubApp,
	getGithub,
	getGithubRepositories,
	installGithubApp,
} from '@/lib/github.functions';
import { getInfrastructure, getPreferences } from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import { generateDefaultHostname } from '@/lib/website-defaults';
import { addWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';

import { DeploymentProjectPicker } from './deployment-project-picker';

export function GithubSettings({ inline = false }: { inline?: boolean }) {
	const [organization, setOrganization] = useState('');
	const query = useQuery({
		queryKey: ['github'],
		queryFn: async () => unwrap(await getGithub()),
	});
	const action = useMutation({
		mutationFn: async (kind: 'create' | 'install') => {
			if (kind === 'install') {
				window.location.assign(unwrap(await installGithubApp()));
				return;
			}
			const result = unwrap(
				await createGithubApp({ data: { organization: organization || undefined } }),
			);
			const form = document.createElement('form');
			form.method = 'POST';
			if (inline) {
				form.target = '_blank';
				form.rel = 'noopener';
			}
			form.action = result.action;
			const input = document.createElement('input');
			input.type = 'hidden';
			input.name = 'manifest';
			input.value = result.manifest;
			form.append(input);
			document.body.append(form);
			form.submit();
			form.remove();
		},
	});
	return (
		<Card
			title={inline ? m.github_connect_title() : m.github_app_title()}
			description={m.github_desc()}
		>
			{query.isPending && <p role="status">{m.github_checking()}</p>}
			{query.data?.configured ? (
				<div className="space-y-4">
					<p>
						<strong>{query.data.slug}</strong> · {m.github_connected_suffix()}
					</p>
					<p className="text-sm text-muted-foreground">{m.github_install_prompt()}</p>
					{query.data.installations.map((installation) => (
						<p key={installation.id}>
							{m.github_installed_account({ account: installation.account })}
						</p>
					))}
					<div className="flex flex-wrap gap-3">
						{inline ? (
							<Button asChild>
								<a
									href={`https://github.com/apps/${query.data.slug}/installations/new`}
									target="_blank"
									rel="noreferrer"
								>
									{m.github_manage_access()}
								</a>
							</Button>
						) : (
							<Button
								disabled={action.isPending}
								onClick={() => action.mutate('install')}
							>
								{m.github_manage_access()}
							</Button>
						)}

						<Button variant="outline" asChild>
							<a
								href={`https://github.com/apps/${query.data.slug}`}
								target="_blank"
								rel="noreferrer"
							>
								{m.github_open_app()}
							</a>
						</Button>
					</div>
				</div>
			) : query.data ? (
				<div className="space-y-4">
					<p>{m.github_create_intro()}</p>
					<FieldGroup asChild>
						<label>
							<span>{m.github_org_label()}</span>
							<Input
								value={organization}
								onChange={(event) => setOrganization(event.target.value)}
								placeholder={m.github_org_placeholder()}
							/>
						</label>
					</FieldGroup>
					<p className="text-sm text-muted-foreground">{m.github_https_note()}</p>
					<Button disabled={action.isPending} onClick={() => action.mutate('create')}>
						{m.github_create_app()}
					</Button>
				</div>
			) : null}
			{inline && (
				<div className="mt-4 space-y-2">
					<p className="text-sm text-muted-foreground">
						{m.github_inline_refresh_hint()}
					</p>
					<Button
						type="button"
						variant="outline"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
					>
						{m.github_refresh()}
					</Button>
					<Button variant="ghost" asChild>
						<a href="https://github.com/signup" target="_blank" rel="noreferrer">
							{m.github_create_account()}
						</a>
					</Button>
				</div>
			)}
			{(query.error || action.error) && (
				<FieldError className="mt-4">
					{query.error?.message ?? action.error?.message}
				</FieldError>
			)}
		</Card>
	);
}

export function CreateGithubWebsite({
	type,
	onBack,
	defaults,
	projectId: initialProjectId,
}: {
	type: 'github-static' | 'github-compose';
	onBack: (projectId: string) => void;
	defaults: WebsiteRuntime;
	projectId?: string;
}) {
	const navigate = useNavigate(),
		cache = useQueryClient();
	const app = useQuery({ queryKey: ['github'], queryFn: async () => unwrap(await getGithub()) });
	const serverTouched = useRef(false);
	const hostnameTouched = useRef(false);
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const preferencesQuery = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const defaultServerId = useMemo(
		() => (hosts.data?.servers ? selectDefaultServerId(hosts.data.servers) : ''),
		[hosts.data?.servers],
	);
	const [installation, setInstallation] = useState(0);
	const repositories = useQuery({
		queryKey: ['github-repositories', installation],
		enabled: installation > 0,
		queryFn: async () => unwrap(await getGithubRepositories({ data: installation })),
	});
	const [repositoryId, setRepositoryId] = useState(0);
	const [projectId, setProjectId] = useState(initialProjectId ?? '');
	const [values, setValues] = useState({
		name: '',
		serverId: '',
		hostname: '',
		branch: 'main',
		root: '.',
		build_image: 'node:24-bookworm-slim',
		build_command: 'npm ci && npm run build',
		output: 'dist',
		compose_file: 'compose.yaml',
		service: 'web',
		port: '3000',
		memory: '1024',
		cpu: '1',
	});
	const [automatic, setAutomatic] = useState(true);
	const [key] = useState(() => crypto.randomUUID());
	const defaultDomain = preferencesQuery.data?.defaultDomain?.trim() ?? '';
	useEffect(() => {
		if (!defaultDomain || hostnameTouched.current || values.hostname) return;
		setValues((prev) =>
			prev.hostname ? prev : { ...prev, hostname: generateDefaultHostname(defaultDomain) },
		);
	}, [defaultDomain, values.hostname]);
	const selected = repositories.data?.find((repository) => repository.id === repositoryId);
	const effectiveServerId = serverTouched.current
		? values.serverId
		: values.serverId || defaultServerId;
	const create = useMutation({
		mutationFn: async () => {
			if (!selected) throw new Error(m.github_error_select_repo());
			return unwrap(
				await addWebsite({
					data: {
						idempotencyKey: key,
						name: values.name,
						title: values.name,
						description: '',
						serverId: effectiveServerId,
						...(projectId ? { projectId } : {}),
						hostname: values.hostname,
						language: 'en_US',
						runtime: {
							...defaults,
							type,
							memory_mib: Number(values.memory),
							cpu_cores: Number(values.cpu),
							github: {
								installation_id: installation,
								repository_id: selected.id,
								repository: selected.name,
								branch: values.branch,
								root: values.root,
								build_image: values.build_image,
								build_command: values.build_command,
								output: values.output,
								compose_file: values.compose_file,
								service: values.service,
								port: Number(values.port),
								auto_deploy: automatic,
							},
						},
					},
				}),
			);
		},
		onSuccess: async (site) => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: keys.websites }),
				cache.invalidateQueries({ queryKey: keys.projects }),
				cache.invalidateQueries({ queryKey: keys.overview }),
				cache.invalidateQueries({ queryKey: keys.githubRepositories() }),
				cache.invalidateQueries({ queryKey: keys.fleet }),
			]);
			await navigate({ to: '/websites/$websiteId', params: { websiteId: site.id } });
		},
	});
	const field = (key: keyof typeof values, label: string, inputType = 'text') => (
		<FieldGroup asChild>
			<label>
				<span>{label}</span>
				<Input
					required
					type={inputType}
					step={key === 'cpu' ? '0.1' : undefined}
					min={
						key === 'cpu'
							? 0.1
							: key === 'memory'
								? 256
								: key === 'port'
									? 1
									: undefined
					}
					max={
						key === 'cpu'
							? 16
							: key === 'memory'
								? 16384
								: key === 'port'
									? 65535
									: undefined
					}
					value={values[key]}
					onChange={(event) => {
						if (key === 'hostname') hostnameTouched.current = true;
						setValues((prev) => ({ ...prev, [key]: event.target.value }));
					}}
				/>
			</label>
		</FieldGroup>
	);
	const serverField = (
		<FieldGroup asChild>
			<label>
				<span>{m.github_server_label()}</span>
				<SearchableSelect
					required
					value={effectiveServerId}
					onChange={(event) => {
						serverTouched.current = true;
						setValues((prev) => ({
							...prev,
							serverId: event.target.value,
						}));
					}}
				>
					<option value="">
						{hosts.isLoading && !hosts.data
							? m.github_loading_servers()
							: m.github_choose_server()}
					</option>
					{hosts.data?.servers.map(({ server }) => (
						<option key={server.id} value={server.id}>
							{server.name}
						</option>
					))}
				</SearchableSelect>
			</label>
		</FieldGroup>
	);
	return (
		<>
			<PageHeader
				title={
					type === 'github-static'
						? m.github_deploy_static_title()
						: m.github_deploy_compose_title()
				}
				description={m.github_deploy_desc()}
			>
				<Button
					type="button"
					variant="outline"
					onClick={() => onBack(projectId)}
					disabled={create.isPending}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					{m.github_all_website_types()}
				</Button>
			</PageHeader>
			{!app.data?.configured || app.data.installations.length === 0 ? (
				<div className="space-y-5">
					<GithubSettings inline />
					<Card title={m.github_deployment_project()}>
						<div className="grid gap-5 md:grid-cols-2">
							{serverField}
							<DeploymentProjectPicker
								value={projectId}
								onChange={setProjectId}
								serverId={effectiveServerId}
							/>
						</div>
					</Card>
				</div>
			) : (
				<form
					className="space-y-5"
					onSubmit={(event) => {
						event.preventDefault();
						create.mutate();
					}}
				>
					<fieldset disabled={create.isPending} className="space-y-5">
						<Card title={m.github_repo_and_server()}>
							<div className="grid gap-5 md:grid-cols-2">
								{field('name', m.github_field_website_name())}
								{field('hostname', m.github_field_primary_hostname())}
								{serverField}
								<DeploymentProjectPicker
									value={projectId}
									onChange={setProjectId}
									serverId={effectiveServerId}
								/>
								<FieldGroup asChild>
									<label>
										<span>{m.github_account_label()}</span>
										<SearchableSelect
											required
											value={installation ? String(installation) : ''}
											onChange={(event) => {
												setInstallation(Number(event.target.value));
												setRepositoryId(0);
											}}
										>
											<option value="">{m.github_choose_account()}</option>
											{app.data?.installations.map((item) => (
												<option key={item.id} value={item.id}>
													{item.account}
												</option>
											))}
										</SearchableSelect>
									</label>
								</FieldGroup>
								<FieldGroup asChild>
									<label>
										<span>{m.github_repo_label()}</span>
										<SearchableSelect
											required
											value={repositoryId ? String(repositoryId) : ''}
											onChange={(event) => {
												const repo = repositories.data?.find(
													(item) =>
														item.id === Number(event.target.value),
												);
												setRepositoryId(Number(event.target.value));
												if (repo)
													setValues({ ...values, branch: repo.branch });
											}}
										>
											<option value="">{m.github_choose_repo()}</option>
											{repositories.data?.map((repo) => (
												<option key={repo.id} value={repo.id}>
													{repo.name}
													{repo.private
														? m.github_repo_private_suffix()
														: ''}
												</option>
											))}
										</SearchableSelect>
									</label>
								</FieldGroup>
								{field('branch', m.github_field_branch())}
								{field('root', m.github_field_project_dir())}
							</div>
						</Card>
						<Card
							title={
								type === 'github-static'
									? m.github_section_build()
									: m.github_section_compose()
							}
						>
							<div className="grid gap-5 md:grid-cols-2">
								{type === 'github-static' ? (
									<>
										{field('build_image', m.github_field_build_image())}
										{field('build_command', m.github_field_build_command())}
										{field('output', m.github_field_output_dir())}
									</>
								) : (
									<>
										{field('compose_file', m.github_field_compose_file())}
										{field('service', m.github_field_http_service())}
										{field('port', m.github_field_http_port(), 'number')}
									</>
								)}
								{field('memory', m.github_field_memory(), 'number')}
								{field('cpu', m.github_field_cpu(), 'number')}
							</div>
							<p className="text-sm text-muted-foreground mt-4">
								{type === 'github-static'
									? m.github_static_note()
									: m.github_compose_note()}
							</p>
						</Card>
						<Card title={m.github_section_deployment()}>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={automatic}
									onChange={(event) => setAutomatic(event.target.checked)}
								/>
								{m.github_auto_deploy()}
							</label>
							<p className="text-sm text-muted-foreground mt-4">
								{m.github_storage_note()}
							</p>
						</Card>
						{[app.error, hosts.error, repositories.error, create.error]
							.filter(Boolean)
							.map((error, index) => (
								<FieldError key={index}>{error?.message}</FieldError>
							))}
						<Button type="submit" disabled={!selected || !effectiveServerId}>
							{create.isPending
								? m.github_queuing_deployment()
								: m.github_deploy_website()}
						</Button>
					</fieldset>
				</form>
			)}
		</>
	);
}
