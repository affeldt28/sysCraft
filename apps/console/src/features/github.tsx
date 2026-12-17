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
			title={inline ? 'Connect GitHub' : 'GitHub App'}
			description="Connect repositories from your personal account or organization."
		>
			{query.isPending && <p role="status">Checking GitHub connection…</p>}
			{query.data?.configured ? (
				<div className="space-y-4">
					<p>
						<strong>{query.data.slug}</strong> · GitHub App connected
					</p>
					<p className="text-sm text-muted-foreground">
						Install the app and select the public or private repositories SysCraft may
						deploy.
					</p>
					{query.data.installations.map((installation) => (
						<p key={installation.id}>{installation.account} · Installed</p>
					))}
					<div className="flex flex-wrap gap-3">
						{inline ? (
							<Button asChild>
								<a
									href={`https://github.com/apps/${query.data.slug}/installations/new`}
									target="_blank"
									rel="noreferrer"
								>
									Install or manage repository access
								</a>
							</Button>
						) : (
							<Button
								disabled={action.isPending}
								onClick={() => action.mutate('install')}
							>
								Install or manage repository access
							</Button>
						)}

						<Button variant="outline" asChild>
							<a
								href={`https://github.com/apps/${query.data.slug}`}
								target="_blank"
								rel="noreferrer"
							>
								Open GitHub App
							</a>
						</Button>
					</div>
				</div>
			) : query.data ? (
				<div className="space-y-4">
					<p>
						Create a private GitHub App in your own account. SysCraft requests read
						access to repository contents and receives push events for deployments.
					</p>
					<FieldGroup asChild>
						<label>
							<span>Organization (optional)</span>
							<Input
								value={organization}
								onChange={(event) => setOrganization(event.target.value)}
								placeholder="Leave empty for a personal account"
							/>
						</label>
					</FieldGroup>
					<p className="text-sm text-muted-foreground">
						Your SysCraft public URL must use HTTPS and be reachable by GitHub. The
						private key is encrypted in SysCraft; no personal access token is needed.
					</p>
					<Button disabled={action.isPending} onClick={() => action.mutate('create')}>
						Create GitHub App
					</Button>
				</div>
			) : null}
			{inline && (
				<div className="mt-4 space-y-2">
					<p className="text-sm text-muted-foreground">
						Complete setup in the GitHub tab, then return here to refresh the
						connection.
					</p>
					<Button
						type="button"
						variant="outline"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
					>
						Refresh GitHub connection
					</Button>
					<Button variant="ghost" asChild>
						<a href="https://github.com/signup" target="_blank" rel="noreferrer">
							Create a GitHub account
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
			if (!selected) throw new Error('Select an accessible repository.');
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
				<span>Server</span>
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
						{hosts.isLoading && !hosts.data ? 'Loading servers…' : 'Choose server'}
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
						? 'Deploy static site from GitHub'
						: 'Deploy Compose from GitHub'
				}
				description="Choose a repository, configure the deployment, and connect a hostname."
			>
				<Button
					type="button"
					variant="outline"
					onClick={() => onBack(projectId)}
					disabled={create.isPending}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					All website types
				</Button>
			</PageHeader>
			{!app.data?.configured || app.data.installations.length === 0 ? (
				<div className="space-y-5">
					<GithubSettings inline />
					<Card title="Deployment project">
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
						<Card title="Repository and server">
							<div className="grid gap-5 md:grid-cols-2">
								{field('name', 'Website name')}
								{field('hostname', 'Primary hostname')}
								{serverField}
								<DeploymentProjectPicker
									value={projectId}
									onChange={setProjectId}
									serverId={effectiveServerId}
								/>
								<FieldGroup asChild>
									<label>
										<span>GitHub account</span>
										<SearchableSelect
											required
											value={installation ? String(installation) : ''}
											onChange={(event) => {
												setInstallation(Number(event.target.value));
												setRepositoryId(0);
											}}
										>
											<option value="">Choose account</option>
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
										<span>Repository</span>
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
											<option value="">Choose repository</option>
											{repositories.data?.map((repo) => (
												<option key={repo.id} value={repo.id}>
													{repo.name}
													{repo.private ? ' · Private' : ''}
												</option>
											))}
										</SearchableSelect>
									</label>
								</FieldGroup>
								{field('branch', 'Branch')}
								{field('root', 'Project directory')}
							</div>
						</Card>
						<Card
							title={
								type === 'github-static'
									? 'Build and output'
									: 'Compose configuration'
							}
						>
							<div className="grid gap-5 md:grid-cols-2">
								{type === 'github-static' ? (
									<>
										{field('build_image', 'Build image')}
										{field('build_command', 'Build command')}
										{field('output', 'Output directory')}
									</>
								) : (
									<>
										{field('compose_file', 'Compose file')}
										{field('service', 'HTTP service')}
										{field('port', 'HTTP service port', 'number')}
									</>
								)}
								{field('memory', 'Memory per container (MiB)', 'number')}
								{field('cpu', 'CPU cores per container', 'number')}
							</div>
							<p className="text-sm text-muted-foreground mt-4">
								{type === 'github-static'
									? 'The build runs in a separate container. Only the output directory is served, with an index.html fallback for client-side routes.'
									: 'SysCraft manages container names, HTTP routing, networks, resource limits and persistent storage. Host access, privileged services, external volumes and lifecycle hooks are unavailable.'}
							</p>
						</Card>
						<Card title="Deployment">
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={automatic}
									onChange={(event) => setAutomatic(event.target.checked)}
								/>
								Deploy automatically when this branch receives a push
							</label>
							<p className="text-sm text-muted-foreground mt-4">
								Persistent files are stored under
								/var/lib/syscraft/github-&lt;website-id&gt;. HTTP uses your hosting
								proxy; HTTPS follows its configuration.
							</p>
						</Card>
						{[app.error, hosts.error, repositories.error, create.error]
							.filter(Boolean)
							.map((error, index) => (
								<FieldError key={index}>{error?.message}</FieldError>
							))}
						<Button type="submit" disabled={!selected || !effectiveServerId}>
							{create.isPending ? 'Queuing deployment…' : 'Deploy website'}
						</Button>
					</fieldset>
				</form>
			)}
		</>
	);
}
