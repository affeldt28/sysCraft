import type {
	GitBuildStrategy,
	PublicDeploymentRecord,
	PublicGitCredential,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Card, DataTable, Modal, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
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
import { getProjects } from '@/lib/projects.functions';
import { unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import { generateDefaultHostname } from '@/lib/website-defaults';
import { getWebsite } from '@/lib/websites.functions';

const inputClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}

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

export function GitWebsiteTabs({ id, active }: { id: string; active: string }) {
	return (
		<Tabs
			active={active}
			items={[
				'overview',
				'domains',
				'deployments',
				'environments',
				'files',
				'settings',
				'logs',
				'activity',
			].map((tab) => ({
				label: tab[0]!.toUpperCase() + tab.slice(1),
				href: `/websites/${id}${tab === 'overview' ? '' : `/${tab}`}`,
			}))}
		/>
	);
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
			title="Deployment build logs"
			description={
				deployment
					? `${deployment.branch}${deployment.commitSha ? ` · ${deployment.commitSha.slice(0, 12)}` : ''}`
					: undefined
			}
		>
			<div className="space-y-4">
				<pre className="max-h-96 overflow-auto rounded-md border bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
					{deployment?.logExcerpt || 'No build log output recorded yet.'}
				</pre>
				<div className="flex justify-end">
					<Button type="button" variant="outline" onClick={onClose}>
						Close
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
	const projectsQuery = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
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
			<PageHeader
				title="Git Deployments"
				description="Deploy static applications and Docker containers from Git repositories using isolated containerized builds."
			>
				{onBack && (
					<Button type="button" variant="outline" onClick={onBack}>
						<ArrowLeft size={14} aria-hidden="true" />
						All website types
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
				<Card title="Deploy Git application">
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							deploySite.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Application name">
								<Input
									required
									value={appName}
									onChange={(e) => setAppName(e.target.value)}
									placeholder="docs-site"
								/>
							</Field>
							<Field label="Domain">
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
							</Field>
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Target server">
								<SearchableSelect
									value={effectiveServerId}
									onChange={(e) => {
										serverTouched.current = true;
										setServerId(e.target.value);
									}}
									required
								>
									<option value="">Select server</option>
									{servers.map((srv) => (
										<option key={srv.id} value={srv.id}>
											{srv.name} ({srv.hostname})
										</option>
									))}
								</SearchableSelect>
							</Field>
							<Field label="Project (optional)">
								<SearchableSelect
									value={projectId}
									onChange={(e) => setProjectId(e.target.value)}
								>
									<option value="">No project</option>
									{(projectsQuery.data ?? []).map((proj) => (
										<option key={proj.id} value={proj.id}>
											{proj.name}
										</option>
									))}
								</SearchableSelect>
							</Field>
							<Field label="Build strategy">
								<SearchableSelect
									value={buildStrategy}
									onChange={(e) =>
										setBuildStrategy(e.target.value as GitBuildStrategy)
									}
								>
									<option value="static">Static site build</option>
									<option value="dockerfile">Dockerfile build</option>
								</SearchableSelect>
							</Field>
						</div>
						<Field label="Repository URL (HTTPS or SSH)">
							<Input
								required
								value={repoUrl}
								onChange={(e) => setRepoUrl(e.target.value)}
								placeholder="https://git.example.org/org/app.git"
							/>
						</Field>
						<div className="grid gap-3 sm:grid-cols-3">
							<Field label="Branch">
								<Input
									required
									value={branch}
									onChange={(e) => setBranch(e.target.value)}
								/>
							</Field>
							<Field label="Tag (optional)">
								<Input
									value={tag}
									onChange={(e) => setTag(e.target.value)}
									placeholder="v1.0.0"
								/>
							</Field>
							<Field label="Repository credential">
								<SearchableSelect
									value={credentialId}
									onChange={(e) => setCredentialId(e.target.value)}
								>
									<option value="">Public repository</option>
									{credentials.map((cred) => (
										<option key={cred.id} value={cred.id}>
											{cred.name} ({cred.authType})
										</option>
									))}
								</SearchableSelect>
							</Field>
						</div>
						{buildStrategy === 'static' ? (
							<div className="grid gap-3 sm:grid-cols-3">
								<Field label="Root directory">
									<Input
										value={rootDirectory}
										onChange={(e) => setRootDirectory(e.target.value)}
									/>
								</Field>
								<Field label="Build command">
									<Input
										value={buildCommand}
										onChange={(e) => setBuildCommand(e.target.value)}
									/>
								</Field>
								<Field label="Output directory">
									<Input
										value={outputDirectory}
										onChange={(e) => setOutputDirectory(e.target.value)}
									/>
								</Field>
							</div>
						) : (
							<div className="grid gap-3 sm:grid-cols-3">
								<Field label="Root directory">
									<Input
										value={rootDirectory}
										onChange={(e) => setRootDirectory(e.target.value)}
									/>
								</Field>
								<Field label="Dockerfile path">
									<Input
										value={dockerfilePath}
										onChange={(e) => setDockerfilePath(e.target.value)}
									/>
								</Field>
								<Field label="Container port">
									<Input
										type="number"
										min={1}
										max={65535}
										value={port}
										onChange={(e) => setPort(e.target.value)}
									/>
								</Field>
							</div>
						)}
						{buildStrategy === 'static' && (
							<Field label="Builder container image">
								<Input
									value={buildImage}
									onChange={(e) => setBuildImage(e.target.value)}
								/>
							</Field>
						)}
						<Field label="Environment variables (KEY=value per line, encrypted at rest)">
							<textarea
								className={`${inputClass} min-h-20 font-mono text-xs`}
								value={envLines}
								onChange={(e) => setEnvLines(e.target.value)}
								placeholder="NODE_ENV=production"
							/>
						</Field>
						<Button type="submit" disabled={deploySite.isPending || !effectiveServerId}>
							{deploySite.isPending ? 'Queuing deployment…' : 'Create & deploy'}
						</Button>
					</form>
				</Card>

				<Card title="Repository credentials">
					<form
						className="mb-5 space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveCredential.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Credential name">
								<Input
									required
									value={credName}
									onChange={(e) => setCredName(e.target.value)}
									placeholder="Private deploy token"
								/>
							</Field>
							<Field label="Authentication type">
								<SearchableSelect
									value={credAuthType}
									onChange={(e) =>
										setCredAuthType(e.target.value as 'https_token' | 'ssh_key')
									}
								>
									<option value="https_token">HTTPS token</option>
									<option value="ssh_key">SSH private key</option>
								</SearchableSelect>
							</Field>
						</div>
						{credAuthType === 'https_token' ? (
							<div className="grid gap-3 sm:grid-cols-2">
								<Field label="Username (optional)">
									<Input
										value={credUsername}
										onChange={(e) => setCredUsername(e.target.value)}
										placeholder="oauth2"
									/>
								</Field>
								<Field label="Access token">
									<Input
										required
										type="password"
										value={credToken}
										onChange={(e) => setCredToken(e.target.value)}
									/>
								</Field>
							</div>
						) : (
							<>
								<Field label="SSH private key">
									<textarea
										required
										className={`${inputClass} min-h-24 font-mono text-xs`}
										value={credSshKey}
										onChange={(e) => setCredSshKey(e.target.value)}
									/>
								</Field>
								<Field label="SSH known_hosts entry (recommended)">
									<Input
										value={credKnownHosts}
										onChange={(e) => setCredKnownHosts(e.target.value)}
										placeholder="git.example.org ssh-ed25519 AAAA..."
									/>
								</Field>
							</>
						)}
						<Button type="submit" variant="outline" disabled={saveCredential.isPending}>
							Save encrypted credential
						</Button>
					</form>

					<DataTable<PublicGitCredential>
						rows={credentials}
						empty="No repository credentials configured."
						columns={[
							{
								key: 'name',
								label: 'Name',
								value: (row) => row.name,
							},
							{
								key: 'authType',
								label: 'Type',
								value: (row) => row.authType,
							},
							{
								key: 'fingerprint',
								label: 'Fingerprint',
								value: (row) => row.fingerprint,
								render: (row) => (
									<code className="text-xs">{row.fingerprint.slice(0, 12)}</code>
								),
							},
							{
								key: 'actions',
								label: 'Actions',
								value: () => '',
								render: (row) => (
									<Button
										type="button"
										variant="outline"
										disabled={removeCredential.isPending}
										onClick={() => removeCredential.mutate(row.id)}
									>
										Delete
									</Button>
								),
							},
						]}
					/>
				</Card>
			</div>

			<Card title="Recent deployments">
				<DataTable<PublicDeploymentRecord>
					rows={data?.deployments ?? []}
					empty="No Git deployments recorded yet."
					columns={[
						{
							key: 'website',
							label: 'Website',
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
							label: 'Ref & commit',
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
							value: (row) => row.deploymentStatus,
							render: (row) => (
								<div className="flex items-center gap-2">
									<Badge status={row.deploymentStatus} />
									{row.isActive && <Badge status="Active" />}
								</div>
							),
						},
						{
							key: 'logs',
							label: 'Logs',
							value: () => '',
							render: (row) => (
								<Button
									type="button"
									variant="outline"
									onClick={() => setLogRecord(row)}
								>
									Inspect logs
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
			if (!rollbackTarget) throw new Error('Select a revision first.');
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
				title={site ? `${site.name} · Deployments` : 'Deployments'}
				description={
					site?.runtime.git
						? `${site.runtime.git.repositoryUrl} (${site.runtime.git.buildStrategy})`
						: undefined
				}
			/>
			<GitWebsiteTabs id={id} active={`/websites/${id}/deployments`} />

			{(siteQuery.error || historyQuery.error || trigger.error || rollback.error) && (
				<p
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
					role="alert"
				>
					{
						(siteQuery.error ?? historyQuery.error ?? trigger.error ?? rollback.error)
							?.message
					}
				</p>
			)}

			{site?.runtime.git && (
				<Card title="Trigger new deployment" className="mb-5">
					<form
						className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end"
						onSubmit={(e) => {
							e.preventDefault();
							trigger.mutate();
						}}
					>
						<Field label="Branch">
							<Input
								value={branch}
								onChange={(e) => setBranch(e.target.value)}
								placeholder={site.runtime.git.branch}
							/>
						</Field>
						<Field label="Tag (optional)">
							<Input
								value={tag}
								onChange={(e) => setTag(e.target.value)}
								placeholder="v1.0.1"
							/>
						</Field>
						<Field label="Commit SHA (optional)">
							<Input
								value={commitSha}
								onChange={(e) => setCommitSha(e.target.value)}
								placeholder="abc1234"
							/>
						</Field>
						<Button type="submit" disabled={trigger.isPending}>
							{trigger.isPending ? 'Queuing…' : 'Deploy revision'}
						</Button>
					</form>
				</Card>
			)}

			<Card title="Deployment history">
				<DataTable<PublicDeploymentRecord>
					rows={history}
					empty="No deployments recorded for this website."
					columns={[
						{
							key: 'revision',
							label: 'Revision',
							value: (row) => `${row.branch} ${row.commitSha ?? ''}`,
							render: (row) => (
								<div className="space-y-1">
									<div className="font-mono text-xs">
										{row.tag ?? row.branch}
										{row.commitSha ? ` @ ${row.commitSha.slice(0, 12)}` : ''}
									</div>
									{row.rollbackOfDeploymentId && (
										<span className="text-xs text-muted-foreground">
											Rollback of {row.rollbackOfDeploymentId.slice(0, 8)}
										</span>
									)}
								</div>
							),
						},
						{
							key: 'image',
							label: 'Artifact',
							value: (row) => row.imageDigest ?? row.imageTag ?? '',
							render: (row) => (
								<span className="font-mono text-xs">
									{row.imageDigest?.slice(0, 19) ??
										row.imageTag?.split(':').at(-1) ??
										'Pending'}
								</span>
							),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => row.deploymentStatus,
							render: (row) => (
								<div className="flex items-center gap-2">
									<Badge status={row.deploymentStatus} />
									{row.isActive && <Badge status="Active" />}
								</div>
							),
						},
						{
							key: 'createdAt',
							label: 'Started',
							value: (row) => row.startedAt ?? row.createdAt,
						},
						{
							key: 'actions',
							label: 'Actions',
							value: () => '',
							render: (row) => (
								<div className="flex gap-2">
									<Button
										type="button"
										variant="outline"
										onClick={() => setLogRecord(row)}
									>
										Build logs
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
												Roll back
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
				title="Confirm application rollback"
				description="Rollback switches the active container image revision after health checks pass."
			>
				{rollbackTarget && (
					<div className="space-y-4 text-sm">
						<div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
							Application rollback restores the previous container image only.
							Database migrations and persistent volume data are not rolled back
							automatically; restore a verified backup separately if schema changes
							are incompatible.
						</div>
						<dl className="grid grid-cols-2 gap-3 text-xs">
							<div>
								<dt className="text-muted-foreground">Target revision</dt>
								<dd className="font-mono">
									{rollbackTarget.tag ?? rollbackTarget.branch}
									{rollbackTarget.commitSha
										? ` @ ${rollbackTarget.commitSha.slice(0, 12)}`
										: ''}
								</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">Image artifact</dt>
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
							<span>
								I understand this rolls back the application container revision only
								and does not revert database or persistent volume data.
							</span>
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
								Cancel
							</Button>
							<Button
								type="button"
								disabled={!ackDbUnchanged || rollback.isPending}
								onClick={() => rollback.mutate()}
							>
								{rollback.isPending ? 'Rolling back…' : 'Confirm rollback'}
							</Button>
						</div>
					</div>
				)}
			</Modal>
		</>
	);
}
