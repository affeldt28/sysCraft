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
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { Check } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { formatDateTime } from '@/lib/format';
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
import { m } from '@/paraglide/messages';
import { getLocale } from '@/paraglide/runtime';
import { DockerLogs } from './docker-logs';
import { OperationPanel } from './docker-management';
import { PhpOverrideMark } from './php-management';
import { CreateHostedWebsite } from './website-hosting/create-website';
import { DomainDns, defaults, RuntimeFields, WebsiteUsage } from './website-hosting/runtime-fields';
import { WebsiteSecurity } from './website-security';

export { CreateHostedWebsite };

const websiteActionLabels: Record<'start' | 'stop' | 'restart', () => string> = {
	start: () => m.websites_cmd_start(),
	stop: () => m.websites_cmd_stop(),
	restart: () => m.websites_cmd_restart(),
};

const websiteActionLowerLabels: Record<'start' | 'stop' | 'restart', () => string> = {
	start: () => m.websites_cmd_start_lower(),
	stop: () => m.websites_cmd_stop_lower(),
	restart: () => m.websites_cmd_restart_lower(),
};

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
				title={m.nav_websites_domains()}
				description={m.websites_page_desc()}
				children={
					<Button asChild>
						<NavLink href="/websites/new">{m.nav_add_website()}</NavLink>
					</Button>
				}
			/>
			{query.isPending && <p role="status">{m.php_loading_websites()}</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{action.error && <p role="alert">{action.error.message}</p>}
			<DataTable
				rows={(query.data ?? []).filter(
					(r) => statusFilter === 'all' || r.observedState === statusFilter,
				)}
				filter={
					<SearchableSelect
						aria-label={m.websites_filter_status_aria()}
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
								{v === 'all' ? m.websites_filter_all() : translateStatus(v)}
							</option>
						))}
					</SearchableSelect>
				}
				actions={(row) => [
					...(['start', 'stop', 'restart'] as const).map((command) => ({
						label: websiteActionLowerLabels[command](),
						disabled:
							action.isPending ||
							['Pending', 'Running'].includes(row.provisioningStatus) ||
							row.observedState === 'deleted',
						onClick: () => action.mutate({ id: row.id, command }),
					})),
					{
						label: m.websites_delete(),
						danger: true,
						onClick: () =>
							void navigate({
								to: '/websites/$websiteId/settings',
								params: { websiteId: row.id },
							}),
					},
				]}
				searchLabel={m.websites_search()}
				columns={[
					{
						key: 'name',
						label: m.maintenance_col_website(),
						value: (r) => r.name,
						render: (r) => <NavLink href={`/websites/${r.id}`}>{r.name}</NavLink>,
					},
					{ key: 'domain', label: 'Domain', value: (r) => r.primaryDomain },
					{
						key: 'runtime',
						label: m.create_site_col_runtime(),
						value: (r) =>
							r.runtime.type === 'wordpress'
								? `WordPress / PHP ${r.runtime.php.version}`
								: r.runtime.type === 'github-static'
									? 'GitHub · Static'
									: 'GitHub · Compose',
					},
					{ key: 'server', label: m.github_server_label(), value: (r) => r.serverId },
					{
						key: 'status',
						label: 'Status',
						value: (r) =>
							translateStatus(
								r.provisioningStatus === 'Succeeded'
									? r.observedState
									: r.provisioningStatus,
							),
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
						label: m.live_metric_cpu(),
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
						label: m.live_metric_memory(),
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
						label: m.websites_col_created(),
						value: (r) => r.createdAt,
						render: (r) => new Date(r.createdAt).toLocaleDateString(getLocale()),
					},
				]}
				empty={m.websites_empty()}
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
				<PageHeader title={m.websites_default_title()} />
				{query.error ? (
					<p role="alert">{query.error.message}</p>
				) : (
					<p role="status">{m.websites_loading_one()}</p>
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
					description={`${site.primaryDomain} · ${site.runtime.type === 'github-static' ? m.websites_gh_static_sub() : m.websites_gh_compose_sub()}`}
				>
					<Button
						disabled={busy || site.observedState === 'deleted'}
						onClick={() => command.mutate({ command: 'redeploy' })}
					>
						{m.websites_deploy_latest()}
					</Button>
					{(['start', 'stop', 'restart'] as const).map((action) => (
						<Button
							key={action}
							variant="outline"
							disabled={busy || site.observedState === 'deleted'}
							onClick={() => command.mutate({ command: action })}
						>
							{websiteActionLabels[action]()}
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
					<Card title={m.websites_gh_card_title()}>
						<dl className="grid grid-cols-2 gap-4.5 md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
							<div>
								<dt>{m.github_repo_label()}</dt>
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
								<dt>{m.github_field_branch()}</dt>
								<dd>{github.branch}</dd>
							</div>
							<div>
								<dt>{m.websites_gh_deployed_commit()}</dt>
								<dd>
									{observation?.deployment?.commit?.slice(0, 12) ||
										m.websites_gh_not_deployed()}
								</dd>
							</div>
							<div>
								<dt>{m.websites_gh_auto_deploy()}</dt>
								<dd>
									{github.auto_deploy
										? m.websites_gh_on_push()
										: m.websites_gh_manual()}
								</dd>
							</div>
							<div>
								<dt>{m.github_field_project_dir()}</dt>
								<dd>{github.root}</dd>
							</div>
							<div>
								<dt>Status</dt>
								<dd>
									{translateStatus(site.observedState)} ·{' '}
									{translateStatus(site.provisioningStatus)}
								</dd>
							</div>
							{site.runtime.type === 'github-static' ? (
								<>
									<div>
										<dt>{m.github_field_build_command()}</dt>
										<dd>{github.build_command}</dd>
									</div>
									<div>
										<dt>{m.github_field_output_dir()}</dt>
										<dd>{github.output}</dd>
									</div>
								</>
							) : (
								<>
									<div>
										<dt>{m.github_field_compose_file()}</dt>
										<dd>{github.compose_file}</dd>
									</div>
									<div>
										<dt>{m.github_field_http_service()}</dt>
										<dd>
											{github.service}:{github.port}
										</dd>
									</div>
								</>
							)}
						</dl>
					</Card>
					<Card title={m.websites_storage_title()}>
						<p className="break-all">/var/lib/syscraft/github-{id}</p>
						<p className="text-sm text-muted-foreground mt-3">
							{m.websites_gh_storage_note()}
						</p>
						<NavLink href="/settings" className="underline inline-block mt-4">
							{m.websites_gh_manage_access()}
						</NavLink>
					</Card>
				</div>
				<OperationPanel resourceId={id} />
				{observation?.container_id && (
					<DockerLogs serverId={site.serverId} id={observation.container_id} />
				)}
				<ScopedAccessCard scopeType="website" targetId={id} />
				<Card title={m.websites_delete()}>
					<ConfirmPhrasePanel
						phrase={site.name}
						inputLabel={m.websites_confirm_type_name()}
						acknowledgeLabel={purgeData ? m.websites_confirm_no_recovery() : undefined}
						confirmLabel={m.websites_delete()}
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
							{m.websites_gh_purge_label()}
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
							? m.websites_subtitle_git_static()
							: m.websites_subtitle_git_container()
						: isDefaultNginx
							? m.projects_service_default_nginx()
							: m.nav_wordpress()
				} · ${translateStatus(site.observedState)}`}
				children={
					<div className="flex gap-2">
						{gitConfig ? (
							<Button asChild variant="outline">
								<NavLink href={`/websites/${id}/deployments`}>
									{m.nav_deployments()}
								</NavLink>
							</Button>
						) : !isDefaultNginx ? (
							site.observedState === 'deleted' ? (
								<Button type="button" variant="outline" disabled>
									{m.nav_clone()}
								</Button>
							) : (
								<Button asChild variant="outline">
									<NavLink href={`/websites/${id}/clone`}>
										{m.nav_clone()}
									</NavLink>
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
								{websiteActionLabels[action]()}
							</Button>
						))}
					</div>
				}
			/>
			<WebsiteTabs id={id} siteType={site.type} active={tab} />
			{site.environmentKind === 'staging' && site.sourceWebsiteId && (
				<Card title={m.websites_staging_card_title()}>
					<p className="mb-2 text-sm text-muted-foreground">
						{m.websites_staging_card_desc()}
					</p>
					<NavLink href={`/websites/${site.sourceWebsiteId}/staging/${id}`}>
						{m.websites_staging_manage_link()}
					</NavLink>
				</Card>
			)}
			{query.error && (
				<p role="alert">{m.websites_obs_query_error({ message: query.error.message })}</p>
			)}
			{site.observationError && <p role="alert">{m.websites_obs_site_error()}</p>}
			{command.error && <p role="alert">{command.error.message}</p>}
			{!site.lastDeploymentAt &&
				['Failed', 'Interrupted', 'Cancelled'].includes(site.provisioningStatus) && (
					<Card title={m.websites_retry_card_title()}>
						<p>{m.websites_retry_card_desc()}</p>
						<Button
							disabled={busy}
							onClick={() => command.mutate({ command: 'retry' })}
						>
							{m.websites_retry_button()}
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
					<Card title={m.websites_runtime_title()}>
						<p>
							{m.websites_runtime_status_line({
								observed: translateStatus(site.observedState),
								provisioning: translateStatus(site.provisioningStatus),
							})}
						</p>
						{gitConfig ? (
							<>
								<p>
									{m.websites_runtime_git_line({
										strategy: gitConfig.buildStrategy,
										port: gitConfig.port,
										memory: site.runtime.memory_mib,
										cpu: site.runtime.cpu_cores,
									})}
								</p>
								<p className="text-xs text-muted-foreground break-all">
									{gitConfig.repositoryUrl} ({gitConfig.tag ?? gitConfig.branch})
								</p>
							</>
						) : isDefaultNginx ? (
							<p>
								{m.websites_runtime_nginx_line({
									memory: site.runtime.memory_mib,
									cpu: site.runtime.cpu_cores,
								})}
							</p>
						) : (
							<p>
								{m.websites_runtime_php_line({
									php: site.runtime.php.version,
									memory: site.runtime.memory_mib,
									cpu: site.runtime.cpu_cores,
								})}
							</p>
						)}
						<p>
							{m.websites_health_label({
								state:
									observation?.healthy == null
										? m.websites_health_not_measured()
										: observation.healthy
											? m.status_healthy()
											: m.status_unhealthy(),
							})}
						</p>
						<p>
							{m.websites_last_deployment({
								time: site.lastDeploymentAt
									? formatDateTime(site.lastDeploymentAt)
									: m.websites_not_completed(),
							})}
						</p>
						{observation?.drift.length ? (
							<p role="alert">
								{m.websites_drift({ items: observation.drift.join(', ') })}
							</p>
						) : null}
						{site.observedState === 'running' && site.lastDeploymentAt && (
							<a
								href={websiteOrigin}
								target="_blank"
								rel="noreferrer"
								className="underline"
							>
								{m.projects_open_website()}
							</a>
						)}
					</Card>
					<Card title={m.websites_resources_title()}>
						<p>
							{m.websites_files_line({
								volume: observation?.volume_id ?? m.websites_not_provisioned(),
							})}
						</p>
						{isDefaultNginx ? (
							<p className="text-sm text-muted-foreground">
								{m.websites_nginx_storage_note()}
							</p>
						) : (
							<>
								<p>
									{m.websites_db_line_prefix()}
									{site.database ? (
										<NavLink href={`/databases/${site.database.id}`}>
											{site.database.name} · {site.database.instanceName}
										</NavLink>
									) : (
										<>
											{observation?.database_name ?? m.status_pending()} ·
											Existing MariaDB
										</>
									)}
									{site.database ? '' : m.websites_db_existing_suffix()}
								</p>
								<p>
									{m.websites_db_user_line({
										user: observation?.database_user ?? m.status_pending(),
									})}
								</p>
							</>
						)}
						<p>
							{m.websites_private_network({
								network: observation?.network_id ?? m.status_pending(),
							})}
						</p>
						<p className="text-sm mt-3">{m.websites_retention_note()}</p>
					</Card>
				</div>
			)}
			{tab === 'security' ? (
				<WebsiteSecurity websiteId={id} serverId={site.serverId} />
			) : null}
			{tab === 'domains' && (
				<Card title={m.websites_domains_card_title()}>
					<p className="mb-3 text-sm">
						{observation?.http_port
							? m.websites_observed_http_port({ port: observation.http_port })
							: m.websites_http_port_unavailable()}
					</p>
					{routing.error && (
						<p role="alert">
							{m.websites_traefik_error({ message: routing.error.message })}
						</p>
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
							<FormField label={m.websites_additional_hostname()}>
								<Input
									value={alias}
									required
									maxLength={253}
									onChange={(event) => setAlias(event.target.value)}
								/>
							</FormField>
							<Button type="submit" disabled={busy}>
								{m.websites_add_alias()}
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
					<p className="mt-4 text-sm">{m.websites_acme_http_note()}</p>
					<OperationPanel serverId={site.serverId} resourceId={id} />
				</Card>
			)}
			{tab === 'wordpress' && (
				<div className="space-y-5">
					<Card title={m.nav_wordpress()}>
						<p>
							{m.websites_wp_installed({
								version: String(wp?.version ?? m.status_pending()),
							})}
						</p>
						<p>
							{m.websites_wp_summary({
								php: site.runtime.php.version,
								plugins: list('plugins').length,
								themes: list('themes').length,
							})}
						</p>
						<p>
							{m.websites_wp_core_updates({
								updates: wp?.core_updates?.length
									? wp.core_updates.join(', ')
									: m.websites_wp_core_none(),
							})}
						</p>
						{site.observedState === 'running' && site.lastDeploymentAt && (
							<a
								className="underline"
								href={`${websiteOrigin}/wp-admin/`}
								target="_blank"
								rel="noreferrer"
							>
								{m.websites_wp_open_admin()}
							</a>
						)}

						<div className="flex gap-3 mt-4">
							{[
								['info', m.websites_wp_refresh()],
								['core_check', m.websites_wp_check_core()],
								['core_update', m.websites_wp_update_core()],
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
							{m.websites_wp_ack_updates()}
						</label>
					</Card>
					{(['plugins', 'themes'] as const).map((kind) => (
						<Card
							key={kind}
							title={
								kind === 'plugins'
									? m.maintenance_scope_plugins()
									: m.maintenance_scope_themes()
							}
						>
							{list(kind).length === 0 ? (
								<p>{m.websites_wp_no_inventory()}</p>
							) : (
								list(kind).map((row) => (
									<div
										key={row.name}
										className="flex flex-wrap justify-between gap-3 border-b py-3"
									>
										<span>
											{row.name} · {row.version} ·{' '}
											{row.status ? translateStatus(row.status) : ''}{' '}
											{row.update === 'available'
												? m.websites_wp_update_avail({
														version: row.update_version ?? '',
													})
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
													? m.websites_wp_deactivate()
													: m.websites_wp_activate()}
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
												{m.websites_wp_update_item()}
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
								{kind === 'plugins'
									? m.websites_wp_update_all_plugins()
									: m.websites_wp_update_all_themes()}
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
						<p>{m.websites_logs_pending()}</p>
					</Card>
				))}
			{tab === 'settings' && (
				<div className="mb-5">
					<Card title={m.websites_runtime_config_title()}>
						<p className="text-sm mb-4">{m.websites_runtime_config_note()}</p>
						<RuntimeFields
							value={runtimeDraft ?? site.runtime}
							versions={phpPreferences.data?.phpVersions}
							phpOverrideLabel={
								websitePhpDefault &&
								(!site.projectId || phpProjects.data) &&
								(runtimeDraft ?? site.runtime).php.version !== websitePhpDefault
									? projectPhp
										? m.php_overrides_project()
										: m.php_overrides_global()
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
							{m.websites_runtime_config_ack()}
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
							{m.websites_runtime_save()}
						</Button>
					</Card>
				</div>
			)}
			{tab === 'settings' && (
				<div className="space-y-5">
					<ScopedAccessCard scopeType="website" targetId={id} />
					<Card title={m.websites_remove_title()}>
						<p className="mb-4">{m.websites_remove_note()}</p>
						<ConfirmPhrasePanel
							phrase={site.name}
							inputLabel={m.websites_remove_phrase_label({ name: site.name })}
							acknowledgeLabel={
								purgeData || purgeDatabase
									? m.websites_remove_ack_purge()
									: undefined
							}
							confirmLabel={m.websites_remove_button()}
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
								{m.websites_purge_files()}
							</label>
							<label className="block">
								<Input
									type="checkbox"
									checked={purgeDatabase}
									disabled={Boolean(site.database)}
									onChange={(e) => setPurgeDatabase(e.target.checked)}
								/>{' '}
								{m.websites_purge_database()}
							</label>
							{site.database && (
								<p className="text-sm">
									{m.websites_managed_db_retained_prefix()}
									<NavLink href={`/databases/${site.database.id}`}>
										{m.websites_managed_db_retained_link()}
									</NavLink>
									{m.websites_managed_db_retained_suffix()}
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
