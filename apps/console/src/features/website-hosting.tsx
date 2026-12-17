import {
	type WebsiteCommand,
	type WebsiteRuntime,
	websiteObservationSchema,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { HostingTools } from '@/components/hosting-tools';
import { ScopedAccessCard } from '@/components/scoped-access-card';
import {
	Badge,
	Card,
	ConfirmPhrasePanel,
	DataTable,
	FormField,
	INPUT_CLASS,
	NavLink,
	PageHeader,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { Check } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { getPreferences } from '@/lib/infrastructure.functions';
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
	getWebsite,
	getWebsiteRouting,
	getWebsites,
	mutateWebsite,
} from '@/lib/websites.functions';
import { DockerLogs } from './docker-logs';
import { OperationPanel } from './docker-management';
import { PhpOverrideMark } from './php-management';
import { CreateHostedWebsite } from './website-hosting/create-website';
import {
	DomainDns,
	defaults,
	RuntimeFields,
	routeLabels,
	WebsiteUsage,
} from './website-hosting/runtime-fields';
import { WebsiteSecurity } from './website-security';

export { CreateHostedWebsite };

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
					<Button asChild>
						<NavLink href="/websites/new">Create website</NavLink>
					</Button>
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
	const [purgeData, setPurgeData] = useState(false),
		[purgeDatabase, setPurgeDatabase] = useState(false),
		[ack, setAck] = useState(false);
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
						<dl className="grid grid-cols-2 gap-4.5 md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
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
				<ScopedAccessCard scopeType="website" targetId={id} />
				<Card title="Delete website">
					<ConfirmPhrasePanel
						phrase={site.name}
						inputLabel="Type the website name to confirm"
						acknowledgeLabel={
							purgeData
								? 'I understand there is no automatic recovery point'
								: undefined
						}
						confirmLabel="Delete website"
						confirmVariant="outline"
						disabled={site.observedState === 'deleted'}
						pending={busy}
						onConfirm={() =>
							command.mutate({
								command: 'delete',
								purgeData,
								acknowledgeNoBackup: purgeData,
							})
						}
					>
						<label className="flex items-center gap-2">
							<Input
								type="checkbox"
								checked={purgeData}
								onChange={(event) => setPurgeData(event.target.checked)}
							/>
							Also delete repository files, builds and application data
						</label>
					</ConfirmPhrasePanel>
				</Card>
			</>
		);
	}
	const wp = observation?.wordpress;
	const gitConfig = site.runtime.git;
	const isDefaultNginx = site.runtime.type === 'default-nginx';
	const list = (kind: 'plugins' | 'themes') =>
		Array.isArray(wp?.[kind]) ? (wp[kind] as Array<Record<string, string>>) : [];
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
							<Button asChild variant="outline">
								<NavLink href={`/websites/${id}/deployments`}>Deployments</NavLink>
							</Button>
						) : !isDefaultNginx ? (
							site.observedState === 'deleted' ? (
								<Button type="button" variant="outline" disabled>
									Clone
								</Button>
							) : (
								<Button asChild variant="outline">
									<NavLink href={`/websites/${id}/clone`}>Clone</NavLink>
								</Button>
							)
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
			<WebsiteTabs id={id} siteType={site.type} active={tab} />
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
					<HostingTools id={id} siteType={site.type} />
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
							<FormField label="Additional hostname">
								<Input
									value={alias}
									required
									maxLength={253}
									onChange={(event) => setAlias(event.target.value)}
								/>
							</FormField>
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
				<div className="space-y-5">
					<ScopedAccessCard scopeType="website" targetId={id} />
					<Card title="Remove website">
						<p className="mb-4">
							The shared database server and router are preserved. Files and the
							website database are retained by default.
						</p>
						<ConfirmPhrasePanel
							phrase={site.name}
							inputLabel={`Type ${site.name} to remove this website`}
							acknowledgeLabel={
								purgeData || purgeDatabase
									? 'I understand this cannot be recovered automatically.'
									: undefined
							}
							confirmLabel="Remove website"
							disabled={site.observedState === 'deleted'}
							pending={busy}
							onConfirm={() =>
								command.mutate({
									command: 'delete',
									purgeData,
									purgeDatabase,
									acknowledgeNoBackup: purgeData || purgeDatabase,
								})
							}
						>
							<label className="block">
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
									The managed database is retained. After removal, detach this
									website and delete its database explicitly from{' '}
									<NavLink href={`/databases/${site.database.id}`}>
										database management
									</NavLink>
									.
								</p>
							)}
						</ConfirmPhrasePanel>
					</Card>
				</div>
			)}
			{['overview', 'activity'].includes(tab) && (
				<div className="mt-5">
					<OperationPanel serverId={site.serverId} resourceId={id} />
				</div>
			)}
		</>
	);
}
