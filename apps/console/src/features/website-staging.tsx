import type {
	StagingAccessProtection,
	StagingSafetyConfig,
	StagingSyncMode,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
	Badge,
	Card,
	ConfirmPhrasePanel,
	DataTable,
	ErrorState,
	FormField,
	INPUT_CLASS,
	LoadingState,
	NavLink,
	PageHeader,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { formatDateTime } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import {
	createStaging,
	getStagingEnvironmentDetails,
	getStagingEnvironments,
	promoteStaging,
	refreshStaging,
	updateStagingAccess,
} from '@/lib/staging.functions';
import { getWebsite, mutateWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';

const defaultSafety: StagingSafetyConfig = {
	wpEnvironmentType: 'staging',
	disableOutboundMail: true,
	disableWpCron: true,
	blockIndexing: true,
	blockExternalHttp: false,
};

export function StagingEnvironmentsPanel({ websiteId }: { websiteId: string }) {
	const qc = useQueryClient();
	const siteQ = useQuery({
		queryKey: ['website', websiteId],
		queryFn: async () => unwrap(await getWebsite({ data: websiteId })),
	});
	const listQ = useQuery({
		queryKey: ['website-staging', websiteId],
		queryFn: async () => unwrap(await getStagingEnvironments({ data: websiteId })),
	});
	const refresh = useMutation({
		mutationFn: async ({ stagingId, mode }: { stagingId: string; mode: StagingSyncMode }) =>
			unwrap(
				await refreshStaging({
					data: {
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: stagingId,
						mode,
					},
				}),
			),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: ['website-staging', websiteId] });
		},
	});

	if (siteQ.error) return <p role="alert">{siteQ.error.message}</p>;
	const site = siteQ.data;
	if (!site) return <p className="text-sm text-muted-foreground">{m.staging_loading()}</p>;

	if (site.environmentKind === 'staging' && site.sourceWebsiteId) {
		return (
			<>
				<PageHeader
					title={site.name}
					description={m.staging_header_single({
						domain: site.primaryDomain,
						state: translateStatus(site.observedState),
					})}
				/>
				<WebsiteTabs id={websiteId} siteType={site.type} active="staging" />
				<Card title={m.staging_source_card_title()}>
					<p className="mb-3 text-sm text-muted-foreground">
						{m.staging_source_card_desc()}
					</p>
					<div className="flex flex-wrap gap-3">
						<Button asChild>
							<NavLink href={`/websites/${site.sourceWebsiteId}/staging/${site.id}`}>
								{m.staging_open_controls()}
							</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href={`/websites/${site.sourceWebsiteId}`}>
								{m.staging_view_production()}
							</NavLink>
						</Button>
					</div>
				</Card>
			</>
		);
	}

	const items = listQ.data ?? [];

	return (
		<>
			<PageHeader
				title={site.name}
				description={m.staging_header_list({ domain: site.primaryDomain })}
				children={
					site.type === 'wordpress' ? (
						<Button asChild>
							<NavLink href={`/websites/${websiteId}/staging/new`}>
								{m.staging_create_button()}
							</NavLink>
						</Button>
					) : null
				}
			/>
			<WebsiteTabs id={websiteId} siteType={site.type} active="staging" />
			{listQ.error && <ErrorState error={listQ.error} className="mb-4" />}
			{refresh.error && <ErrorState error={refresh.error} className="mb-4" />}
			{site.type !== 'wordpress' ? (
				<Card title={m.nav_staging()}>
					<p className="text-sm text-muted-foreground">{m.staging_unsupported_note()}</p>
				</Card>
			) : (
				<Card title={m.staging_card_list_title()}>
					<DataTable
						empty={m.staging_list_empty()}
						columns={[
							{
								key: 'name',
								label: m.staging_col_environment(),
								value: (row) => row.name,
								render: (row) => (
									<NavLink href={`/websites/${websiteId}/staging/${row.id}`}>
										{row.name}
									</NavLink>
								),
							},
							{
								key: 'hostname',
								label: m.live_col_hostname(),
								value: (row) => row.primaryDomain,
							},
							{
								key: 'server',
								label: m.github_server_label(),
								value: (row) => row.serverName,
							},
							{
								key: 'database',
								label: m.create_site_col_database(),
								value: (row) => row.databaseName ?? m.status_managed(),
							},
							{
								key: 'status',
								label: 'Status',
								value: (row) => translateStatus(row.observedState),
								render: (row) => <Badge status={row.observedState} />,
							},
							{
								key: 'synced',
								label: m.staging_col_last_synced(),
								value: (row) =>
									row.lastSyncedAt
										? formatDateTime(row.lastSyncedAt)
										: m.staging_pending_initial_sync(),
							},
							{
								key: 'actions',
								label: m.common_actions(),
								value: (row) => row.id,
								render: (row) => (
									<div className="flex items-center gap-2">
										<Button
											type="button"
											variant="outline"
											disabled={
												refresh.isPending ||
												['Pending', 'Running'].includes(
													row.provisioningStatus,
												)
											}
											onClick={() =>
												refresh.mutate({
													stagingId: row.id,
													mode: 'files_and_database',
												})
											}
										>
											{m.staging_refresh_from_prod()}
										</Button>
										<NavLink href={`/websites/${websiteId}/staging/${row.id}`}>
											{m.common_manage()}
										</NavLink>
									</div>
								),
							},
						]}
						rows={items}
					/>
				</Card>
			)}
		</>
	);
}

export function CreateStagingEnvironmentPage({ websiteId }: { websiteId: string }) {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const siteQ = useQuery({
		queryKey: ['website', websiteId],
		queryFn: async () => unwrap(await getWebsite({ data: websiteId })),
	});
	const site = siteQ.data;
	const [name, setName] = useState('');
	const [hostname, setHostname] = useState('');
	const [mode, setMode] = useState<StagingAccessProtection['mode']>('basic_auth');
	const [basicAuthUsername, setBasicAuthUsername] = useState('reviewer');
	const [basicAuthPassword, setBasicAuthPassword] = useState('');
	const [cidrText, setCidrText] = useState('');
	const [blockIndexing, setBlockIndexing] = useState(true);
	const [disableOutboundMail, setDisableOutboundMail] = useState(true);
	const [disableWpCron, setDisableWpCron] = useState(true);
	const [blockExternalHttp, setBlockExternalHttp] = useState(false);
	const [wpEnvironmentType, setWpEnvironmentType] = useState<'staging' | 'development'>(
		'staging',
	);
	const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

	useEffect(() => {
		if (!site) return;
		if (!name) setName(`${site.name}-staging`);
		if (!hostname) setHostname(`staging.${site.primaryDomain}`);
	}, [site, name, hostname]);

	const create = useMutation({
		mutationFn: async () => {
			const allowedCidrs = cidrText
				.split(/[,\s]+/)
				.map((v) => v.trim())
				.filter(Boolean);
			return unwrap(
				await createStaging({
					data: {
						idempotencyKey,
						sourceWebsiteId: websiteId,
						name: name.trim(),
						hostname: hostname.trim().toLowerCase(),
						accessProtection: {
							mode,
							...(mode === 'basic_auth' || mode === 'basic_auth_and_ip'
								? {
										basicAuthUsername: basicAuthUsername.trim(),
										basicAuthPassword,
									}
								: {}),
							allowedCidrs:
								mode === 'ip_allowlist' || mode === 'basic_auth_and_ip'
									? allowedCidrs
									: [],
							blockIndexing,
						},
						safetyConfig: {
							wpEnvironmentType,
							disableOutboundMail,
							disableWpCron,
							blockIndexing,
							blockExternalHttp,
						},
					},
				}),
			);
		},
		onSuccess: (res) => {
			setIdempotencyKey(crypto.randomUUID());
			qc.invalidateQueries({ queryKey: ['website-staging', websiteId] });
			navigate({
				to: '/websites/$websiteId/staging/$stagingId',
				params: { websiteId, stagingId: res.website.id },
			});
		},
	});

	if (!site) return <p className="text-sm text-muted-foreground">{m.websites_loading_one()}</p>;

	const needsAuth = mode === 'basic_auth' || mode === 'basic_auth_and_ip';
	const needsIp = mode === 'ip_allowlist' || mode === 'basic_auth_and_ip';

	return (
		<>
			<PageHeader
				title={m.staging_create_button()}
				description={m.staging_create_subtitle({ domain: site.primaryDomain })}
				children={
					<Button asChild variant="outline">
						<NavLink href={`/websites/${websiteId}/staging`}>
							{m.staging_back_to_list()}
						</NavLink>
					</Button>
				}
			/>
			<WebsiteTabs id={websiteId} siteType={site.type} active="staging" />
			<form
				className="grid gap-5 lg:grid-cols-2"
				onSubmit={(event) => {
					event.preventDefault();
					create.mutate();
				}}
			>
				<Card title={m.staging_section_env_host()}>
					<div className="space-y-4">
						<FormField label={m.staging_field_name()}>
							<Input
								className={INPUT_CLASS}
								required
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</FormField>
						<FormField label={m.staging_field_hostname()}>
							<Input
								className={INPUT_CLASS}
								required
								placeholder={`staging.${site.primaryDomain}`}
								value={hostname}
								onChange={(e) => setHostname(e.target.value)}
							/>
						</FormField>
						<FormField label={m.staging_field_classification()}>
							<SearchableSelect
								value={wpEnvironmentType}
								onChange={(e) =>
									setWpEnvironmentType(
										e.target.value as 'staging' | 'development',
									)
								}
							>
								<option value="staging">{m.staging_type_staging()}</option>
								<option value="development">{m.staging_type_development()}</option>
							</SearchableSelect>
						</FormField>
					</div>
				</Card>

				<Card title={m.staging_section_protection()}>
					<div className="space-y-4">
						<FormField label={m.staging_field_access()}>
							<SearchableSelect
								value={mode}
								onChange={(e) =>
									setMode(e.target.value as StagingAccessProtection['mode'])
								}
							>
								<option value="basic_auth">{m.staging_access_basic()}</option>
								<option value="ip_allowlist">{m.staging_access_ip()}</option>
								<option value="basic_auth_and_ip">{m.staging_access_both()}</option>
								<option value="none">{m.staging_access_public()}</option>
							</SearchableSelect>
						</FormField>
						{needsAuth && (
							<div className="grid gap-3 sm:grid-cols-2">
								<FormField label={m.staging_basic_user()}>
									<Input
										className={INPUT_CLASS}
										required
										value={basicAuthUsername}
										onChange={(e) => setBasicAuthUsername(e.target.value)}
									/>
								</FormField>
								<FormField label={m.staging_basic_pass()}>
									<Input
										className={INPUT_CLASS}
										type="password"
										required
										minLength={12}
										value={basicAuthPassword}
										onChange={(e) => setBasicAuthPassword(e.target.value)}
									/>
								</FormField>
							</div>
						)}
						{needsIp && (
							<FormField label={m.staging_allowed_ips()}>
								<Input
									className={INPUT_CLASS}
									required
									placeholder="203.0.113.0/24, 198.51.100.10"
									value={cidrText}
									onChange={(e) => setCidrText(e.target.value)}
								/>
							</FormField>
						)}
						<div className="space-y-2 text-sm">
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={blockIndexing}
									onChange={(e) => setBlockIndexing(e.target.checked)}
								/>
								{m.staging_opt_noindex()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={disableOutboundMail}
									onChange={(e) => setDisableOutboundMail(e.target.checked)}
								/>
								{m.staging_opt_no_mail()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={disableWpCron}
									onChange={(e) => setDisableWpCron(e.target.checked)}
								/>
								{m.staging_opt_no_cron()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={blockExternalHttp}
									onChange={(e) => setBlockExternalHttp(e.target.checked)}
								/>
								{m.staging_opt_no_http()}
							</label>
						</div>
					</div>
				</Card>

				<div className="lg:col-span-2 flex items-center gap-3">
					<Button type="submit" disabled={create.isPending}>
						{create.isPending ? m.staging_provisioning() : m.staging_provision_button()}
					</Button>
					{create.error && <p role="alert">{create.error.message}</p>}
				</div>
			</form>
		</>
	);
}

export function StagingEnvironmentDetailPage({
	websiteId,
	stagingId,
}: {
	websiteId: string;
	stagingId: string;
}) {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const detailQ = useQuery({
		queryKey: ['staging-detail', stagingId],
		queryFn: async () => unwrap(await getStagingEnvironmentDetails({ data: stagingId })),
		refetchInterval: (query) =>
			query.state.data && ['Pending', 'Running'].includes(query.state.data.provisioningStatus)
				? 2000
				: false,
	});
	const detail = detailQ.data;

	const [refreshMode, setRefreshMode] = useState<StagingSyncMode>('files_and_database');
	const [promoteMode, setPromoteMode] = useState<StagingSyncMode>('files_and_database');
	const [confirmDomain, setConfirmDomain] = useState('');
	const [ackOverwrite, setAckOverwrite] = useState(false);
	const [purgeData, setPurgeData] = useState(true);

	const [protectMode, setProtectMode] = useState<StagingAccessProtection['mode']>('none');
	const [protectUsername, setProtectUsername] = useState('reviewer');
	const [protectPassword, setProtectPassword] = useState('');
	const [protectCidrs, setProtectCidrs] = useState('');
	const [protectNoindex, setProtectNoindex] = useState(true);
	const [safetyState, setSafetyState] = useState<StagingSafetyConfig>(defaultSafety);

	useEffect(() => {
		if (!detail?.stagingConfig) return;
		setProtectMode(detail.stagingConfig.accessProtection.mode);
		setProtectUsername(detail.stagingConfig.accessProtection.basicAuthUsername ?? 'reviewer');
		setProtectCidrs(detail.stagingConfig.accessProtection.allowedCidrs.join(', '));
		setProtectNoindex(detail.stagingConfig.accessProtection.blockIndexing);
		setSafetyState(detail.stagingConfig.safetyConfig);
	}, [detail?.id]);

	const invalidate = () => {
		qc.invalidateQueries({ queryKey: ['staging-detail', stagingId] });
		qc.invalidateQueries({ queryKey: ['website-staging', websiteId] });
	};

	const lifecycle = useMutation({
		mutationFn: async (cmd: 'start' | 'stop' | 'restart' | 'delete') =>
			unwrap(
				await mutateWebsite({
					data: {
						id: stagingId,
						idempotencyKey: crypto.randomUUID(),
						command: cmd,
						purgeData: cmd === 'delete' ? purgeData : false,
						purgeDatabase: false,
						acknowledgeNoBackup: cmd === 'delete',
					},
				}),
			),
		onSuccess: (_, cmd) => {
			invalidate();
			if (cmd === 'delete') {
				navigate({ to: '/websites/$websiteId/staging', params: { websiteId } });
			}
		},
	});

	const refreshMut = useMutation({
		mutationFn: async () =>
			unwrap(
				await refreshStaging({
					data: {
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: stagingId,
						mode: refreshMode,
					},
				}),
			),
		onSuccess: invalidate,
	});

	const protectMut = useMutation({
		mutationFn: async () => {
			const cidrs = protectCidrs
				.split(/[,\s]+/)
				.map((v) => v.trim())
				.filter(Boolean);
			return unwrap(
				await updateStagingAccess({
					data: {
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: stagingId,
						accessProtection: {
							mode: protectMode,
							...(protectMode === 'basic_auth' || protectMode === 'basic_auth_and_ip'
								? {
										basicAuthUsername: protectUsername.trim(),
										basicAuthPassword: protectPassword,
									}
								: {}),
							allowedCidrs:
								protectMode === 'ip_allowlist' ||
								protectMode === 'basic_auth_and_ip'
									? cidrs
									: [],
							blockIndexing: protectNoindex,
						},
						safetyConfig: safetyState,
					},
				}),
			);
		},
		onSuccess: () => {
			setProtectPassword('');
			invalidate();
		},
	});

	const promoteMut = useMutation({
		mutationFn: async () =>
			unwrap(
				await promoteStaging({
					data: {
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: stagingId,
						mode: promoteMode,
						confirmProductionDomain: confirmDomain.trim().toLowerCase(),
						acknowledgeOverwrite: true,
					},
				}),
			),
		onSuccess: () => {
			setConfirmDomain('');
			setAckOverwrite(false);
			invalidate();
		},
	});

	if (detailQ.error) return <p role="alert">{detailQ.error.message}</p>;
	if (!detail) return <LoadingState message={m.staging_loading_details()} />;

	const busy = ['Pending', 'Running'].includes(detail.provisioningStatus);
	const needsProtectAuth = protectMode === 'basic_auth' || protectMode === 'basic_auth_and_ip';
	const needsProtectIp = protectMode === 'ip_allowlist' || protectMode === 'basic_auth_and_ip';
	const lifecycleLabels = {
		start: () => m.websites_cmd_start(),
		stop: () => m.websites_cmd_stop(),
		restart: () => m.websites_cmd_restart(),
	};

	return (
		<>
			<PageHeader
				title={detail.name}
				description={m.staging_detail_subtitle({
					domain: detail.primaryDomain,
					source: detail.sourceWebsite.primaryDomain,
				})}
				children={
					<div className="flex flex-wrap gap-2">
						{(['start', 'stop', 'restart'] as const).map((action) => (
							<Button
								key={action}
								type="button"
								variant="outline"
								disabled={busy || lifecycle.isPending}
								onClick={() => lifecycle.mutate(action)}
							>
								{lifecycleLabels[action]()}
							</Button>
						))}
						<Button asChild variant="outline">
							<NavLink href={`/websites/${websiteId}/staging`}>
								{m.staging_all_environments()}
							</NavLink>
						</Button>
					</div>
				}
			/>
			<WebsiteTabs id={websiteId} siteType="wordpress" active="staging" />

			<div className="grid gap-5 lg:grid-cols-2">
				<Card title={m.staging_summary_title()}>
					<dl className="grid grid-cols-2 gap-y-2 text-sm">
						<dt className="text-muted-foreground">{m.staging_summary_source()}</dt>
						<dd>
							<NavLink href={`/websites/${detail.sourceWebsite.id}`}>
								{detail.sourceWebsite.name} ({detail.sourceWebsite.primaryDomain})
							</NavLink>
						</dd>
						<dt className="text-muted-foreground">{m.staging_field_hostname()}</dt>
						<dd>{detail.primaryDomain}</dd>
						<dt className="text-muted-foreground">{m.git_field_target_server()}</dt>
						<dd>{detail.serverName}</dd>
						<dt className="text-muted-foreground">Status</dt>
						<dd className="flex items-center gap-2">
							<Badge status={detail.observedState} />
							<span className="text-xs text-muted-foreground">
								({translateStatus(detail.provisioningStatus)})
							</span>
						</dd>
						<dt className="text-muted-foreground">{m.staging_col_last_synced()}</dt>
						<dd>{formatDateTime(detail.lastSyncedAt)}</dd>
						<dt className="text-muted-foreground">{m.staging_summary_isolated_db()}</dt>
						<dd>
							{detail.database
								? `${detail.database.name} (${detail.database.instanceName})`
								: m.status_provisioning()}
						</dd>
						<dt className="text-muted-foreground">{m.staging_summary_components()}</dt>
						<dd>{m.staging_components_count({ count: detail.components.length })}</dd>
					</dl>
				</Card>

				<Card title={m.staging_refresh_title()}>
					<div className="space-y-4">
						<p className="text-sm text-muted-foreground">
							{m.staging_refresh_desc_prefix()}
							<strong>{detail.sourceWebsite.primaryDomain}</strong>
							{m.staging_refresh_desc_suffix()}
						</p>
						<FormField label={m.staging_sync_scope()}>
							<SearchableSelect
								value={refreshMode}
								onChange={(e) => setRefreshMode(e.target.value as StagingSyncMode)}
							>
								<option value="files_and_database">{m.staging_sync_both()}</option>
								<option value="files_only">{m.staging_sync_files()}</option>
								<option value="database_only">{m.staging_sync_db()}</option>
							</SearchableSelect>
						</FormField>
						<Button
							type="button"
							disabled={busy || refreshMut.isPending}
							onClick={() => refreshMut.mutate()}
						>
							{refreshMut.isPending
								? m.staging_queuing_refresh()
								: m.staging_refresh_from_prod()}
						</Button>
						{refreshMut.error && <p role="alert">{refreshMut.error.message}</p>}
					</div>
				</Card>

				<Card title={m.staging_protection_detail_title()}>
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							protectMut.mutate();
						}}
					>
						<FormField label={m.staging_field_access()}>
							<SearchableSelect
								value={protectMode}
								onChange={(e) =>
									setProtectMode(
										e.target.value as StagingAccessProtection['mode'],
									)
								}
							>
								<option value="basic_auth">{m.staging_access_basic()}</option>
								<option value="ip_allowlist">{m.staging_access_ip()}</option>
								<option value="basic_auth_and_ip">{m.staging_access_both()}</option>
								<option value="none">{m.staging_access_none()}</option>
							</SearchableSelect>
						</FormField>
						{needsProtectAuth && (
							<div className="grid gap-3 sm:grid-cols-2">
								<FormField label={m.staging_field_username()}>
									<Input
										className={INPUT_CLASS}
										required
										value={protectUsername}
										onChange={(e) => setProtectUsername(e.target.value)}
									/>
								</FormField>
								<FormField label={m.staging_new_basic_pass()}>
									<Input
										className={INPUT_CLASS}
										type="password"
										required
										minLength={12}
										value={protectPassword}
										onChange={(e) => setProtectPassword(e.target.value)}
									/>
								</FormField>
							</div>
						)}
						{needsProtectIp && (
							<FormField label={m.staging_allowed_cidrs()}>
								<Input
									className={INPUT_CLASS}
									required
									value={protectCidrs}
									onChange={(e) => setProtectCidrs(e.target.value)}
								/>
							</FormField>
						)}
						<div className="space-y-2 text-sm">
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={protectNoindex}
									onChange={(e) => setProtectNoindex(e.target.checked)}
								/>
								{m.staging_send_noindex()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={safetyState.disableOutboundMail}
									onChange={(e) =>
										setSafetyState({
											...safetyState,
											disableOutboundMail: e.target.checked,
										})
									}
								/>
								{m.staging_block_mail()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={safetyState.disableWpCron}
									onChange={(e) =>
										setSafetyState({
											...safetyState,
											disableWpCron: e.target.checked,
										})
									}
								/>
								{m.staging_disable_cron()}
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={safetyState.blockExternalHttp}
									onChange={(e) =>
										setSafetyState({
											...safetyState,
											blockExternalHttp: e.target.checked,
										})
									}
								/>
								{m.staging_block_http()}
							</label>
						</div>
						<Button type="submit" disabled={busy || protectMut.isPending}>
							{m.staging_save_protection()}
						</Button>
						{protectMut.error && <p role="alert">{protectMut.error.message}</p>}
					</form>
				</Card>

				<Card title={m.staging_promote_title()}>
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							promoteMut.mutate();
						}}
					>
						<p className="text-sm text-muted-foreground">
							{m.staging_promote_desc_prefix()}
							<strong>{detail.sourceWebsite.primaryDomain}</strong>
							{m.staging_promote_desc_suffix()}
						</p>
						<p className="text-sm">
							{m.staging_backup_status_label()}
							{detail.hasRecentProductionBackup ? (
								<strong className="text-success">
									{m.staging_backup_verified({
										time: formatDateTime(detail.latestProductionBackupAt!),
									})}
								</strong>
							) : (
								<strong role="alert" className="text-destructive">
									{m.staging_backup_missing()}
								</strong>
							)}
						</p>
						<FormField label={m.staging_changes_to_push()}>
							<SearchableSelect
								value={promoteMode}
								onChange={(e) => setPromoteMode(e.target.value as StagingSyncMode)}
							>
								<option value="files_and_database">{m.staging_push_both()}</option>
								<option value="files_only">{m.staging_push_files()}</option>
								<option value="database_only">{m.staging_push_db()}</option>
							</SearchableSelect>
						</FormField>
						<FormField
							label={m.staging_confirm_overwrite_label({
								domain: detail.sourceWebsite.primaryDomain,
							})}
						>
							<Input
								className={INPUT_CLASS}
								required
								value={confirmDomain}
								onChange={(e) => setConfirmDomain(e.target.value)}
							/>
						</FormField>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								checked={ackOverwrite}
								onChange={(e) => setAckOverwrite(e.target.checked)}
							/>
							{m.staging_confirm_overwrite_ack()}
						</label>
						<Button
							type="submit"
							disabled={
								busy ||
								promoteMut.isPending ||
								!detail.hasRecentProductionBackup ||
								!ackOverwrite ||
								confirmDomain.trim().toLowerCase() !==
									detail.sourceWebsite.primaryDomain
							}
						>
							{promoteMut.isPending
								? m.staging_queuing_promotion()
								: m.staging_push_button()}
						</Button>
						{promoteMut.error && <p role="alert">{promoteMut.error.message}</p>}
					</form>
				</Card>

				<Card title={m.staging_recent_ops()}>
					<DataTable
						empty={m.staging_recent_ops_empty()}
						columns={[
							{
								key: 'type',
								label: m.packages_col_operation(),
								value: (op) => op.type,
							},
							{
								key: 'status',
								label: 'Status',
								value: (op) => translateStatus(op.status),
								render: (op) => <Badge status={op.status} />,
							},
							{
								key: 'progress',
								label: m.staging_col_progress(),
								value: (op) => `${op.progress}%`,
							},
							{
								key: 'createdAt',
								label: m.maintenance_col_started(),
								value: (op) => formatDateTime(op.createdAt),
							},
						]}
						rows={detail.operations}
					/>
				</Card>

				<Card title={m.staging_delete_title()}>
					<div className="space-y-3 text-sm">
						<p className="text-muted-foreground">
							{m.staging_delete_desc_prefix()}
							<strong>{detail.sourceWebsite.primaryDomain}</strong>
							{m.staging_delete_desc_suffix()}
						</p>
						<ConfirmPhrasePanel
							phrase={detail.name}
							inputLabel={m.staging_delete_phrase_label({ name: detail.name })}
							confirmLabel={m.staging_delete_title()}
							confirmVariant="outline"
							disabled={busy}
							pending={lifecycle.isPending}
							onConfirm={() => lifecycle.mutate('delete')}
						>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={purgeData}
									onChange={(e) => setPurgeData(e.target.checked)}
								/>
								{m.staging_delete_purge_volume()}
							</label>
						</ConfirmPhrasePanel>
					</div>
				</Card>
			</div>
		</>
	);
}
