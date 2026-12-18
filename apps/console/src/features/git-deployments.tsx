import type {
	GitBuildStrategy,
	PublicDeploymentRecord,
	PublicGitCredential,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	ErrorState,
	FormField,
	INPUT_CLASS,
	Modal,
	NavLink,
	PageHeader,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { formatDateTime } from '@/lib/format';
import {
	createGitCredential,
	createGitWebsite,
	deleteGitCredential,
	getAllDeployments,
	getGitCredentials,
	getWebsiteDeployments,
	rollbackGitDeployment,
	triggerGitDeployment,
} from '@/lib/git-deployments.functions';
import { getInfrastructure, getPreferences } from '@/lib/infrastructure.functions';
import { unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import { generateDefaultHostname } from '@/lib/website-defaults';
import { getWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';

import { DeploymentProjectPicker } from './deployment-project-picker';

function parseEnvLines(raw: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const line of raw.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eqIdx = trimmed.indexOf('=');
		if (eqIdx <= 0) continue;
		const key = trimmed.slice(0, eqIdx).trim();
		const value = trimmed.slice(eqIdx + 1);
		if (key) result[key] = value;
	}
	return result;
}

function DeploymentLogModal({
	deployment,
	onClose,
}: {
	deployment: PublicDeploymentRecord | null;
	onClose: () => void;
}) {
	return (
		<Modal
			open={Boolean(deployment)}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			title={m.git_log_modal_title()}
			description={
				deployment
					? `${deployment.branch}${deployment.commitSha ? ` · ${deployment.commitSha.slice(0, 12)}` : ''}`
					: undefined
			}
		>
			<div className="space-y-4">
				<pre className="max-h-96 overflow-auto rounded-md border bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
					{deployment?.logExcerpt || m.git_log_empty()}
				</pre>
				<div className="flex justify-end">
					<Button type="button" variant="outline" onClick={onClose}>
						{m.common_close()}
					</Button>
				</div>
			</div>
		</Modal>
	);
}

export function GitDeploymentsConsole({
	initialProjectId,
	onBack,
}: {
	initialProjectId?: string;
	onBack?: () => void;
} = {}) {
	const cache = useQueryClient();
	const deploymentsQuery = useQuery({
		queryKey: ['git-deployments', 'all'],
		queryFn: async () => unwrap(await getAllDeployments()),
		refetchInterval: 10000,
	});
	const credentialsQuery = useQuery({
		queryKey: ['git-credentials'],
		queryFn: async () => unwrap(await getGitCredentials()),
	});
	const infraQuery = useQuery({
		queryKey: ['infrastructure'],
		queryFn: async () => unwrap(await getInfrastructure()),
	});

	const preferencesQuery = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const hostnameTouched = useRef(false);
	const serverTouched = useRef(false);

	const [credName, setCredName] = useState('');
	const [credAuthType, setCredAuthType] = useState<'https_token' | 'ssh_key'>('https_token');
	const [credUsername, setCredUsername] = useState('');
	const [credToken, setCredToken] = useState('');
	const [credSshKey, setCredSshKey] = useState('');
	const [credKnownHosts, setCredKnownHosts] = useState('');

	const [appName, setAppName] = useState('');
	const [hostname, setHostname] = useState('');
	const [serverId, setServerId] = useState('');
	const [projectId, setProjectId] = useState(initialProjectId ?? '');
	const [repoUrl, setRepoUrl] = useState('');
	const [branch, setBranch] = useState('main');
	const [tag, setTag] = useState('');
	const [credentialId, setCredentialId] = useState('');
	const [buildStrategy, setBuildStrategy] = useState<GitBuildStrategy>('static');
	const [rootDirectory, setRootDirectory] = useState('.');
	const [buildImage, setBuildImage] = useState('node:24-bookworm-slim');
	const [buildCommand, setBuildCommand] = useState('npm ci && npm run build');
	const [outputDirectory, setOutputDirectory] = useState('dist');
	const [dockerfilePath, setDockerfilePath] = useState('Dockerfile');
	const [port, setPort] = useState('3000');
	const [envLines, setEnvLines] = useState('');
	const [logRecord, setLogRecord] = useState<PublicDeploymentRecord | null>(null);
	const defaultServerId = useMemo(
		() => selectDefaultServerId(infraQuery.data?.servers ?? []),
		[infraQuery.data?.servers],
	);
	const effectiveServerId = serverTouched.current ? serverId : serverId || defaultServerId;
	const defaultDomain = preferencesQuery.data?.defaultDomain?.trim() ?? '';
	useEffect(() => {
		if (!defaultDomain || hostnameTouched.current || hostname) return;
		setHostname(generateDefaultHostname(defaultDomain));
	}, [defaultDomain, hostname]);

	const saveCredential = useMutation({
		mutationFn: async () =>
			unwrap(
				await createGitCredential({
					data: {
						idempotencyKey: crypto.randomUUID(),
						name: credName.trim(),
						authType: credAuthType,
						...(credAuthType === 'https_token'
							? { username: credUsername.trim() || undefined, token: credToken }
							: {
									sshPrivateKey: credSshKey,
									sshKnownHosts: credKnownHosts.trim() || undefined,
								}),
					},
				}),
			),
		onSuccess: () => {
			setCredName('');
			setCredUsername('');
			setCredToken('');
			setCredSshKey('');
			setCredKnownHosts('');
			return cache.invalidateQueries({ queryKey: ['git-credentials'] });
		},
	});

	const removeCredential = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteGitCredential({ data: id })),
		onSuccess: () => cache.invalidateQueries({ queryKey: ['git-credentials'] }),
	});

	const deploySite = useMutation({
		mutationFn: async () => {
			const envVars = parseEnvLines(envLines);
			return unwrap(
				await createGitWebsite({
					data: {
						idempotencyKey: crypto.randomUUID(),
						name: appName.trim(),
						title: appName.trim(),
						description: '',
						serverId: effectiveServerId,
						...(projectId ? { projectId } : {}),
						hostname: hostname.trim(),
						cpuCores: 1,
						memoryMib: 512,
						restartPolicy: 'unless-stopped',
						git: {
							repositoryUrl: repoUrl.trim(),
							branch: branch.trim() || 'main',
							tag: tag.trim() || undefined,
							credentialId: credentialId || undefined,
							buildStrategy,
							rootDirectory: rootDirectory.trim() || '.',
							buildImage: buildImage.trim() || 'node:24-bookworm-slim',
							buildCommand: buildCommand.trim() || 'npm ci && npm run build',
							outputDirectory: outputDirectory.trim() || 'dist',
							dockerfilePath: dockerfilePath.trim() || 'Dockerfile',
							port: Number(port) || 3000,
						},
						...(Object.keys(envVars).length > 0 ? { envVars } : {}),
					},
				}),
			);
		},
		onSuccess: () => {
			setAppName('');
			setHostname('');
			setRepoUrl('');
			setTag('');
			setEnvLines('');
			return Promise.all([
				cache.invalidateQueries({ queryKey: ['git-deployments', 'all'] }),
				cache.invalidateQueries({ queryKey: ['websites'] }),
				cache.invalidateQueries({ queryKey: ['projects'] }),
			]);
		},
	});

	const servers = (infraQuery.data?.servers ?? []).map((entry) => entry.server);
	const credentials = credentialsQuery.data ?? [];
	const data = deploymentsQuery.data;

	return (
		<>
			<PageHeader title={m.git_console_title()} description={m.git_console_desc()}>
				{onBack && (
					<Button type="button" variant="outline" onClick={onBack}>
						<ArrowLeft size={14} aria-hidden="true" />
						{m.github_all_website_types()}
					</Button>
				)}
			</PageHeader>

			{(deploymentsQuery.error || saveCredential.error || deploySite.error) && (
				<p
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
					role="alert"
				>
					{(deploymentsQuery.error ?? saveCredential.error ?? deploySite.error)?.message}
				</p>
			)}

			<div className="mb-6 grid gap-5 lg:grid-cols-2">
				<Card title={m.git_deploy_card_title()}>
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							deploySite.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.git_field_app_name()}>
								<Input
									required
									value={appName}
									onChange={(e) => setAppName(e.target.value)}
									placeholder="docs-site"
								/>
							</FormField>
							<FormField label="Domain">
								<Input
									required
									value={hostname}
									onChange={(e) => {
										hostnameTouched.current = true;
										setHostname(e.target.value);
									}}
									placeholder={
										defaultDomain ? `app.${defaultDomain}` : 'docs.example.com'
									}
								/>
							</FormField>
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.git_field_target_server()}>
								<SearchableSelect
									value={effectiveServerId}
									onChange={(e) => {
										serverTouched.current = true;
										setServerId(e.target.value);
									}}
									required
								>
									<option value="">{m.git_select_server()}</option>
									{servers.map((srv) => (
										<option key={srv.id} value={srv.id}>
											{srv.name} ({srv.hostname})
										</option>
									))}
								</SearchableSelect>
							</FormField>
							<DeploymentProjectPicker
								value={projectId}
								onChange={setProjectId}
								serverId={effectiveServerId}
							/>
							<FormField label={m.git_field_build_strategy()}>
								<SearchableSelect
									value={buildStrategy}
									onChange={(e) =>
										setBuildStrategy(e.target.value as GitBuildStrategy)
									}
								>
									<option value="static">{m.git_strategy_static()}</option>
									<option value="dockerfile">
										{m.git_strategy_dockerfile()}
									</option>
								</SearchableSelect>
							</FormField>
						</div>
						<FormField label={m.git_field_repo_url()}>
							<Input
								required
								value={repoUrl}
								onChange={(e) => setRepoUrl(e.target.value)}
								placeholder="https://git.example.org/org/app.git"
							/>
						</FormField>
						<div className="grid gap-3 sm:grid-cols-3">
							<FormField label={m.github_field_branch()}>
								<Input
									required
									value={branch}
									onChange={(e) => setBranch(e.target.value)}
								/>
							</FormField>
							<FormField label={m.git_field_tag_optional()}>
								<Input
									value={tag}
									onChange={(e) => setTag(e.target.value)}
									placeholder="v1.0.0"
								/>
							</FormField>
							<FormField label={m.git_field_repo_cred()}>
								<SearchableSelect
									value={credentialId}
									onChange={(e) => setCredentialId(e.target.value)}
								>
									<option value="">{m.git_public_repo()}</option>
									{credentials.map((cred) => (
										<option key={cred.id} value={cred.id}>
											{cred.name} ({cred.authType})
										</option>
									))}
								</SearchableSelect>
							</FormField>
						</div>
						{buildStrategy === 'static' ? (
							<div className="grid gap-3 sm:grid-cols-3">
								<FormField label={m.git_field_root_dir()}>
									<Input
										value={rootDirectory}
										onChange={(e) => setRootDirectory(e.target.value)}
									/>
								</FormField>
								<FormField label={m.github_field_build_command()}>
									<Input
										value={buildCommand}
										onChange={(e) => setBuildCommand(e.target.value)}
									/>
								</FormField>
								<FormField label={m.github_field_output_dir()}>
									<Input
										value={outputDirectory}
										onChange={(e) => setOutputDirectory(e.target.value)}
									/>
								</FormField>
							</div>
						) : (
							<div className="grid gap-3 sm:grid-cols-3">
								<FormField label={m.git_field_root_dir()}>
									<Input
										value={rootDirectory}
										onChange={(e) => setRootDirectory(e.target.value)}
									/>
								</FormField>
								<FormField label={m.git_field_dockerfile_path()}>
									<Input
										value={dockerfilePath}
										onChange={(e) => setDockerfilePath(e.target.value)}
									/>
								</FormField>
								<FormField label={m.git_field_container_port()}>
									<Input
										type="number"
										min={1}
										max={65535}
										value={port}
										onChange={(e) => setPort(e.target.value)}
									/>
								</FormField>
							</div>
						)}
						{buildStrategy === 'static' && (
							<FormField label={m.git_field_builder_image()}>
								<Input
									value={buildImage}
									onChange={(e) => setBuildImage(e.target.value)}
								/>
							</FormField>
						)}
						<FormField label={m.git_field_env_vars()}>
							<textarea
								className={`${INPUT_CLASS} min-h-20 font-mono text-xs`}
								value={envLines}
								onChange={(e) => setEnvLines(e.target.value)}
								placeholder="NODE_ENV=production"
							/>
						</FormField>
						<Button type="submit" disabled={deploySite.isPending || !effectiveServerId}>
							{deploySite.isPending
								? m.github_queuing_deployment()
								: m.git_create_deploy()}
						</Button>
					</form>
				</Card>

				<Card title={m.git_creds_card_title()}>
					<form
						className="mb-5 space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveCredential.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.git_cred_name()}>
								<Input
									required
									value={credName}
									onChange={(e) => setCredName(e.target.value)}
									placeholder={m.git_cred_name_placeholder()}
								/>
							</FormField>
							<FormField label={m.git_cred_auth_type()}>
								<SearchableSelect
									value={credAuthType}
									onChange={(e) =>
										setCredAuthType(e.target.value as 'https_token' | 'ssh_key')
									}
								>
									<option value="https_token">{m.git_auth_https()}</option>
									<option value="ssh_key">{m.git_auth_ssh()}</option>
								</SearchableSelect>
							</FormField>
						</div>
						{credAuthType === 'https_token' ? (
							<div className="grid gap-3 sm:grid-cols-2">
								<FormField label={m.git_cred_username_opt()}>
									<Input
										value={credUsername}
										onChange={(e) => setCredUsername(e.target.value)}
										placeholder="oauth2"
									/>
								</FormField>
								<FormField label={m.git_cred_access_token()}>
									<Input
										required
										type="password"
										value={credToken}
										onChange={(e) => setCredToken(e.target.value)}
									/>
								</FormField>
							</div>
						) : (
							<>
								<FormField label={m.git_cred_ssh_key()}>
									<textarea
										required
										className={`${INPUT_CLASS} min-h-24 font-mono text-xs`}
										value={credSshKey}
										onChange={(e) => setCredSshKey(e.target.value)}
									/>
								</FormField>
								<FormField label={m.git_cred_known_hosts()}>
									<Input
										value={credKnownHosts}
										onChange={(e) => setCredKnownHosts(e.target.value)}
										placeholder="git.example.org ssh-ed25519 AAAA..."
									/>
								</FormField>
							</>
						)}
						<Button type="submit" variant="outline" disabled={saveCredential.isPending}>
							{m.git_cred_save()}
						</Button>
					</form>

					<DataTable<PublicGitCredential>
						rows={credentials}
						empty={m.git_creds_empty()}
						columns={[
							{
								key: 'name',
								label: m.common_name(),
								value: (row) => row.name,
							},
							{
								key: 'authType',
								label: m.common_type(),
								value: (row) => row.authType,
							},
							{
								key: 'fingerprint',
								label: m.fleet_fingerprint(),
								value: (row) => row.fingerprint,
								render: (row) => (
									<code className="text-xs">{row.fingerprint.slice(0, 12)}</code>
								),
							},
							{
								key: 'actions',
								label: m.common_actions(),
								value: () => '',
								render: (row) => (
									<Button
										type="button"
										variant="outline"
										disabled={removeCredential.isPending}
										onClick={() => removeCredential.mutate(row.id)}
									>
										{m.common_delete()}
									</Button>
								),
							},
						]}
					/>
				</Card>
			</div>

			<Card title={m.git_recent_deployments()}>
				<DataTable<PublicDeploymentRecord>
					rows={data?.deployments ?? []}
					empty={m.git_recent_empty()}
					columns={[
						{
							key: 'website',
							label: m.maintenance_col_website(),
							value: (row) => row.websiteId,
							render: (row) => {
								const site = data?.websites.find((w) => w.id === row.websiteId);
								return (
									<NavLink href={`/websites/${row.websiteId}/deployments`}>
										{site
											? `${site.name} (${site.primaryDomain})`
											: row.websiteId}
									</NavLink>
								);
							},
						},
						{
							key: 'ref',
							label: m.git_col_ref_commit(),
							value: (row) => `${row.branch} ${row.commitSha ?? ''}`,
							render: (row) => (
								<span className="font-mono text-xs">
									{row.tag ?? row.branch}
									{row.commitSha ? ` @ ${row.commitSha.slice(0, 8)}` : ''}
								</span>
							),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => translateStatus(row.deploymentStatus),
							render: (row) => (
								<div className="flex items-center gap-2">
									<Badge status={row.deploymentStatus} />
									{row.isActive && <Badge status="Active" />}
								</div>
							),
						},
						{
							key: 'logs',
							label: m.nav_logs(),
							value: () => '',
							render: (row) => (
								<Button
									type="button"
									variant="outline"
									onClick={() => setLogRecord(row)}
								>
									{m.git_inspect_logs()}
								</Button>
							),
						},
					]}
				/>
			</Card>

			<DeploymentLogModal deployment={logRecord} onClose={() => setLogRecord(null)} />
		</>
	);
}

export function WebsiteDeploymentsTab({ id }: { id: string }) {
	const cache = useQueryClient();
	const siteQuery = useQuery({
		queryKey: ['website', id],
		queryFn: async () => unwrap(await getWebsite({ data: id })),
	});
	const historyQuery = useQuery({
		queryKey: ['git-deployments', id],
		queryFn: async () => unwrap(await getWebsiteDeployments({ data: id })),
		refetchInterval: 5000,
	});

	const [branch, setBranch] = useState('');
	const [tag, setTag] = useState('');
	const [commitSha, setCommitSha] = useState('');
	const [logRecord, setLogRecord] = useState<PublicDeploymentRecord | null>(null);
	const [rollbackTarget, setRollbackTarget] = useState<PublicDeploymentRecord | null>(null);
	const [ackDbUnchanged, setAckDbUnchanged] = useState(false);

	const trigger = useMutation({
		mutationFn: async () =>
			unwrap(
				await triggerGitDeployment({
					data: {
						idempotencyKey: crypto.randomUUID(),
						websiteId: id,
						branch: branch.trim() || undefined,
						tag: tag.trim() || undefined,
						commitSha: commitSha.trim() || undefined,
					},
				}),
			),
		onSuccess: () => {
			setTag('');
			setCommitSha('');
			return Promise.all([
				cache.invalidateQueries({ queryKey: ['git-deployments', id] }),
				cache.invalidateQueries({ queryKey: ['website', id] }),
			]);
		},
	});

	const rollback = useMutation({
		mutationFn: async () => {
			if (!rollbackTarget) throw new Error(m.git_err_select_revision());
			return unwrap(
				await rollbackGitDeployment({
					data: {
						idempotencyKey: crypto.randomUUID(),
						websiteId: id,
						deploymentId: rollbackTarget.id,
						acknowledgeDatabaseUnchanged: true,
					},
				}),
			);
		},
		onSuccess: () => {
			setRollbackTarget(null);
			setAckDbUnchanged(false);
			return Promise.all([
				cache.invalidateQueries({ queryKey: ['git-deployments', id] }),
				cache.invalidateQueries({ queryKey: ['website', id] }),
			]);
		},
	});

	const site = siteQuery.data;
	const history = historyQuery.data ?? [];

	return (
		<>
			<PageHeader
				title={site ? m.git_tab_title_named({ name: site.name }) : m.nav_deployments()}
				description={
					site?.runtime.git
						? `${site.runtime.git.repositoryUrl} (${site.runtime.git.buildStrategy})`
						: undefined
				}
			/>
			<WebsiteTabs id={id} siteType={site?.type ?? 'git-docker'} active="deployments" />

			{(siteQuery.error || historyQuery.error || trigger.error || rollback.error) && (
				<ErrorState
					error={siteQuery.error ?? historyQuery.error ?? trigger.error ?? rollback.error}
					className="mb-4"
				/>
			)}

			{site?.runtime.git && (
				<Card title={m.git_trigger_card_title()} className="mb-5">
					<form
						className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end"
						onSubmit={(e) => {
							e.preventDefault();
							trigger.mutate();
						}}
					>
						<FormField label={m.github_field_branch()}>
							<Input
								value={branch}
								onChange={(e) => setBranch(e.target.value)}
								placeholder={site.runtime.git.branch}
							/>
						</FormField>
						<FormField label={m.git_field_tag_optional()}>
							<Input
								value={tag}
								onChange={(e) => setTag(e.target.value)}
								placeholder="v1.0.1"
							/>
						</FormField>
						<FormField label={m.git_field_commit_sha()}>
							<Input
								value={commitSha}
								onChange={(e) => setCommitSha(e.target.value)}
								placeholder="abc1234"
							/>
						</FormField>
						<Button type="submit" disabled={trigger.isPending}>
							{trigger.isPending ? m.git_queuing_short() : m.git_deploy_revision()}
						</Button>
					</form>
				</Card>
			)}

			<Card title={m.git_history_title()}>
				<DataTable<PublicDeploymentRecord>
					rows={history}
					empty={m.git_history_empty()}
					columns={[
						{
							key: 'revision',
							label: m.git_col_revision(),
							value: (row) => `${row.branch} ${row.commitSha ?? ''}`,
							render: (row) => (
								<div className="space-y-1">
									<div className="font-mono text-xs">
										{row.tag ?? row.branch}
										{row.commitSha ? ` @ ${row.commitSha.slice(0, 12)}` : ''}
									</div>
									{row.rollbackOfDeploymentId && (
										<span className="text-xs text-muted-foreground">
											{m.git_rollback_of({
												sha: row.rollbackOfDeploymentId.slice(0, 8),
											})}
										</span>
									)}
								</div>
							),
						},
						{
							key: 'image',
							label: m.git_col_artifact(),
							value: (row) => row.imageDigest ?? row.imageTag ?? '',
							render: (row) => (
								<span className="font-mono text-xs">
									{row.imageDigest?.slice(0, 19) ??
										row.imageTag?.split(':').at(-1) ??
										m.status_pending()}
								</span>
							),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => translateStatus(row.deploymentStatus),
							render: (row) => (
								<div className="flex items-center gap-2">
									<Badge status={row.deploymentStatus} />
									{row.isActive && <Badge status="Active" />}
								</div>
							),
						},
						{
							key: 'createdAt',
							label: m.maintenance_col_started(),
							value: (row) => formatDateTime(row.startedAt ?? row.createdAt),
						},
						{
							key: 'actions',
							label: m.common_actions(),
							value: () => '',
							render: (row) => (
								<div className="flex gap-2">
									<Button
										type="button"
										variant="outline"
										onClick={() => setLogRecord(row)}
									>
										{m.git_build_logs()}
									</Button>
									{!row.isActive &&
										row.deploymentStatus === 'Succeeded' &&
										row.imageTag && (
											<Button
												type="button"
												variant="outline"
												onClick={() => {
													setAckDbUnchanged(false);
													setRollbackTarget(row);
												}}
											>
												{m.git_roll_back()}
											</Button>
										)}
								</div>
							),
						},
					]}
				/>
			</Card>

			<DeploymentLogModal deployment={logRecord} onClose={() => setLogRecord(null)} />

			<Modal
				open={Boolean(rollbackTarget)}
				onOpenChange={(open) => {
					if (!open) {
						setRollbackTarget(null);
						setAckDbUnchanged(false);
					}
				}}
				title={m.git_rollback_title()}
				description={m.git_rollback_desc()}
			>
				{rollbackTarget && (
					<div className="space-y-4 text-sm">
						<div className="rounded-md border border-warning/30 bg-warning-surface p-3 text-xs">
							{m.git_rollback_warning()}
						</div>
						<dl className="grid grid-cols-2 gap-3 text-xs">
							<div>
								<dt className="text-muted-foreground">
									{m.git_rollback_target_rev()}
								</dt>
								<dd className="font-mono">
									{rollbackTarget.tag ?? rollbackTarget.branch}
									{rollbackTarget.commitSha
										? ` @ ${rollbackTarget.commitSha.slice(0, 12)}`
										: ''}
								</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">
									{m.git_rollback_artifact()}
								</dt>
								<dd className="font-mono break-all">{rollbackTarget.imageTag}</dd>
							</div>
						</dl>
						<label className="flex items-start gap-2 text-xs">
							<Input
								type="checkbox"
								className="mt-0.5 h-4 w-4"
								checked={ackDbUnchanged}
								onChange={(e) => setAckDbUnchanged(e.target.checked)}
							/>
							<span>{m.git_rollback_ack()}</span>
						</label>
						<div className="flex justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => {
									setRollbackTarget(null);
									setAckDbUnchanged(false);
								}}
							>
								{m.common_cancel()}
							</Button>
							<Button
								type="button"
								disabled={!ackDbUnchanged || rollback.isPending}
								onClick={() => rollback.mutate()}
							>
								{rollback.isPending
									? m.git_rolling_back()
									: m.git_confirm_rollback()}
							</Button>
						</div>
					</div>
				)}
			</Modal>
		</>
	);
}
