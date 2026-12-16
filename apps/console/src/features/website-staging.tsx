import type {
	StagingAccessProtection,
	StagingSafetyConfig,
	StagingSyncMode,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Card, DataTable, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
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

const inputClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}

function WebsiteTabs({ id }: { id: string }) {
	return (
		<Tabs
			active={`/websites/${id}/staging`}
			items={[
				'overview',
				'domains',
				'wordpress',
				'staging',
				'maintenance',
				'environments',
				'files',
				'security',
				'settings',
				'logs',
				'activity',
			].map((v) => ({
				label: v === 'wordpress' ? 'WordPress' : v[0]!.toUpperCase() + v.slice(1),
				href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
			}))}
		/>
	);
}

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
	if (!site) return <p className="text-sm text-muted-foreground">Loading staging...</p>;

	if (site.environmentKind === 'staging' && site.sourceWebsiteId) {
		return (
			<>
				<PageHeader
					title={site.name}
					description={`${site.primaryDomain} · Staging environment · ${site.observedState}`}
				/>
				<WebsiteTabs id={websiteId} />
				<Card title="Source production website">
					<p className="mb-3 text-sm text-muted-foreground">
						This website is a staging environment. Manage synchronization, access
						protection, and promotion from its staging detail view.
					</p>
					<div className="flex flex-wrap gap-3">
						<Button asChild>
							<NavLink href={`/websites/${site.sourceWebsiteId}/staging/${site.id}`}>
								Open staging controls
							</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href={`/websites/${site.sourceWebsiteId}`}>
								View production website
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
				description={`${site.primaryDomain} · Staging environments`}
				children={
					site.type === 'wordpress' ? (
						<Button asChild>
							<NavLink href={`/websites/${websiteId}/staging/new`}>
								Create staging environment
							</NavLink>
						</Button>
					) : null
				}
			/>
			<WebsiteTabs id={websiteId} />
			{listQ.error && <p role="alert">{listQ.error.message}</p>}
			{refresh.error && <p role="alert">{refresh.error.message}</p>}
			{site.type !== 'wordpress' ? (
				<Card title="Staging">
					<p className="text-sm text-muted-foreground">
						Isolated WordPress staging is available for managed WordPress websites.
					</p>
				</Card>
			) : (
				<Card title="Staging environments">
					<DataTable
						empty="No staging environments created yet. Create an isolated copy to test plugins, themes, or content safely before promoting to production."
						columns={[
							{
								key: 'name',
								label: 'Environment',
								value: (row) => row.name,
								render: (row) => (
									<NavLink href={`/websites/${websiteId}/staging/${row.id}`}>
										{row.name}
									</NavLink>
								),
							},
							{
								key: 'hostname',
								label: 'Hostname',
								value: (row) => row.primaryDomain,
							},
							{
								key: 'server',
								label: 'Server',
								value: (row) => row.serverName,
							},
							{
								key: 'database',
								label: 'Database',
								value: (row) => row.databaseName ?? 'Managed',
							},
							{
								key: 'status',
								label: 'Status',
								value: (row) => row.observedState,
								render: (row) => <Badge status={row.observedState} />,
							},
							{
								key: 'synced',
								label: 'Last synced',
								value: (row) =>
									row.lastSyncedAt
										? new Date(row.lastSyncedAt).toLocaleString()
										: 'Pending initial sync',
							},
							{
								key: 'actions',
								label: 'Actions',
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
											Refresh from production
										</Button>
										<NavLink href={`/websites/${websiteId}/staging/${row.id}`}>
											Manage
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

	if (!site) return <p className="text-sm text-muted-foreground">Loading website...</p>;

	const needsAuth = mode === 'basic_auth' || mode === 'basic_auth_and_ip';
	const needsIp = mode === 'ip_allowlist' || mode === 'basic_auth_and_ip';

	return (
		<>
			<PageHeader
				title="Create staging environment"
				description={`Isolated WordPress copy of ${site.primaryDomain}`}
				children={
					<Button asChild variant="outline">
						<NavLink href={`/websites/${websiteId}/staging`}>
							Back to staging list
						</NavLink>
					</Button>
				}
			/>
			<WebsiteTabs id={websiteId} />
			<form
				className="grid gap-5 lg:grid-cols-2"
				onSubmit={(event) => {
					event.preventDefault();
					create.mutate();
				}}
			>
				<Card title="Environment & hostname">
					<div className="space-y-4">
						<Field label="Staging environment name">
							<Input
								className={inputClass}
								required
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</Field>
						<Field label="Staging hostname">
							<Input
								className={inputClass}
								required
								placeholder={`staging.${site.primaryDomain}`}
								value={hostname}
								onChange={(e) => setHostname(e.target.value)}
							/>
						</Field>
						<Field label="Environment classification">
							<SearchableSelect
								value={wpEnvironmentType}
								onChange={(e) =>
									setWpEnvironmentType(
										e.target.value as 'staging' | 'development',
									)
								}
							>
								<option value="staging">Staging</option>
								<option value="development">Development</option>
							</SearchableSelect>
						</Field>
					</div>
				</Card>

				<Card title="Access protection & safety controls">
					<div className="space-y-4">
						<Field label="Access restriction">
							<SearchableSelect
								value={mode}
								onChange={(e) =>
									setMode(e.target.value as StagingAccessProtection['mode'])
								}
							>
								<option value="basic_auth">HTTP Basic authentication</option>
								<option value="ip_allowlist">IP / CIDR allowlist</option>
								<option value="basic_auth_and_ip">
									Basic Auth and IP allowlist
								</option>
								<option value="none">Publicly reachable (noindex header)</option>
							</SearchableSelect>
						</Field>
						{needsAuth && (
							<div className="grid gap-3 sm:grid-cols-2">
								<Field label="Basic Auth username">
									<Input
										className={inputClass}
										required
										value={basicAuthUsername}
										onChange={(e) => setBasicAuthUsername(e.target.value)}
									/>
								</Field>
								<Field label="Basic Auth password (12+ chars)">
									<Input
										className={inputClass}
										type="password"
										required
										minLength={12}
										value={basicAuthPassword}
										onChange={(e) => setBasicAuthPassword(e.target.value)}
									/>
								</Field>
							</div>
						)}
						{needsIp && (
							<Field label="Allowed IPs / CIDRs (comma-separated)">
								<Input
									className={inputClass}
									required
									placeholder="203.0.113.0/24, 198.51.100.10"
									value={cidrText}
									onChange={(e) => setCidrText(e.target.value)}
								/>
							</Field>
						)}
						<div className="space-y-2 text-sm">
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={blockIndexing}
									onChange={(e) => setBlockIndexing(e.target.checked)}
								/>
								Discourage search engines (`X-Robots-Tag: noindex, nofollow`)
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={disableOutboundMail}
									onChange={(e) => setDisableOutboundMail(e.target.checked)}
								/>
								Block outgoing WordPress emails
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={disableWpCron}
									onChange={(e) => setDisableWpCron(e.target.checked)}
								/>
								Disable automated WP-Cron tasks
							</label>
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={blockExternalHttp}
									onChange={(e) => setBlockExternalHttp(e.target.checked)}
								/>
								Block outbound external HTTP/webhook calls
							</label>
						</div>
					</div>
				</Card>

				<div className="lg:col-span-2 flex items-center gap-3">
					<Button type="submit" disabled={create.isPending}>
						{create.isPending
							? 'Provisioning staging...'
							: 'Provision staging environment'}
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
	const [deleteConfirm, setDeleteConfirm] = useState('');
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
	if (!detail) return <p className="text-sm text-muted-foreground">Loading staging details...</p>;

	const busy = ['Pending', 'Running'].includes(detail.provisioningStatus);
	const needsProtectAuth = protectMode === 'basic_auth' || protectMode === 'basic_auth_and_ip';
	const needsProtectIp = protectMode === 'ip_allowlist' || protectMode === 'basic_auth_and_ip';

	return (
		<>
			<PageHeader
				title={detail.name}
				description={`${detail.primaryDomain} · Staging for ${detail.sourceWebsite.primaryDomain}`}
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
								{action[0]!.toUpperCase() + action.slice(1)}
							</Button>
						))}
						<Button asChild variant="outline">
							<NavLink href={`/websites/${websiteId}/staging`}>
								All staging environments
							</NavLink>
						</Button>
					</div>
				}
			/>
			<WebsiteTabs id={websiteId} />

			<div className="grid gap-5 lg:grid-cols-2">
				<Card title="Environment summary">
					<dl className="grid grid-cols-2 gap-y-2 text-sm">
						<dt className="text-muted-foreground">Source production site</dt>
						<dd>
							<NavLink href={`/websites/${detail.sourceWebsite.id}`}>
								{detail.sourceWebsite.name} ({detail.sourceWebsite.primaryDomain})
							</NavLink>
						</dd>
						<dt className="text-muted-foreground">Staging hostname</dt>
						<dd>{detail.primaryDomain}</dd>
						<dt className="text-muted-foreground">Target server</dt>
						<dd>{detail.serverName}</dd>
						<dt className="text-muted-foreground">Status</dt>
						<dd className="flex items-center gap-2">
							<Badge status={detail.observedState} />
							<span className="text-xs text-muted-foreground">
								({detail.provisioningStatus})
							</span>
						</dd>
						<dt className="text-muted-foreground">Last synced</dt>
						<dd>
							{detail.lastSyncedAt
								? new Date(detail.lastSyncedAt).toLocaleString()
								: 'Never'}
						</dd>
						<dt className="text-muted-foreground">Isolated database</dt>
						<dd>
							{detail.database
								? `${detail.database.name} (${detail.database.instanceName})`
								: 'Provisioning'}
						</dd>
						<dt className="text-muted-foreground">Managed components</dt>
						<dd>{detail.components.length} isolated container/volume resources</dd>
					</dl>
				</Card>

				<Card title="Refresh staging from production">
					<div className="space-y-4">
						<p className="text-sm text-muted-foreground">
							Copy current files and/or database content from{' '}
							<strong>{detail.sourceWebsite.primaryDomain}</strong> into this staging
							environment while preserving isolated staging credentials and safety
							rules.
						</p>
						<Field label="Synchronization scope">
							<SearchableSelect
								value={refreshMode}
								onChange={(e) => setRefreshMode(e.target.value as StagingSyncMode)}
							>
								<option value="files_and_database">Files and database</option>
								<option value="files_only">WordPress files only</option>
								<option value="database_only">Database only</option>
							</SearchableSelect>
						</Field>
						<Button
							type="button"
							disabled={busy || refreshMut.isPending}
							onClick={() => refreshMut.mutate()}
						>
							{refreshMut.isPending
								? 'Queueing refresh...'
								: 'Refresh from production'}
						</Button>
						{refreshMut.error && <p role="alert">{refreshMut.error.message}</p>}
					</div>
				</Card>

				<Card title="Access protection & safety rules">
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							protectMut.mutate();
						}}
					>
						<Field label="Access restriction">
							<SearchableSelect
								value={protectMode}
								onChange={(e) =>
									setProtectMode(
										e.target.value as StagingAccessProtection['mode'],
									)
								}
							>
								<option value="basic_auth">HTTP Basic authentication</option>
								<option value="ip_allowlist">IP / CIDR allowlist</option>
								<option value="basic_auth_and_ip">
									Basic Auth and IP allowlist
								</option>
								<option value="none">No gateway restriction</option>
							</SearchableSelect>
						</Field>
						{needsProtectAuth && (
							<div className="grid gap-3 sm:grid-cols-2">
								<Field label="Username">
									<Input
										className={inputClass}
										required
										value={protectUsername}
										onChange={(e) => setProtectUsername(e.target.value)}
									/>
								</Field>
								<Field label="New Basic Auth password (12+ chars)">
									<Input
										className={inputClass}
										type="password"
										required
										minLength={12}
										value={protectPassword}
										onChange={(e) => setProtectPassword(e.target.value)}
									/>
								</Field>
							</div>
						)}
						{needsProtectIp && (
							<Field label="Allowed CIDRs">
								<Input
									className={inputClass}
									required
									value={protectCidrs}
									onChange={(e) => setProtectCidrs(e.target.value)}
								/>
							</Field>
						)}
						<div className="space-y-2 text-sm">
							<label className="flex items-center gap-2">
								<Input
									type="checkbox"
									checked={protectNoindex}
									onChange={(e) => setProtectNoindex(e.target.checked)}
								/>
								Send `X-Robots-Tag: noindex, nofollow`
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
								Block outbound WordPress emails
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
								Disable WP-Cron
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
								Block external HTTP/webhook calls
							</label>
						</div>
						<Button type="submit" disabled={busy || protectMut.isPending}>
							Save protection & safety settings
						</Button>
						{protectMut.error && <p role="alert">{protectMut.error.message}</p>}
					</form>
				</Card>

				<Card title="Push changes to production">
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							promoteMut.mutate();
						}}
					>
						<p className="text-sm text-muted-foreground">
							Promotion replaces production files and/or database contents with the
							selected staging state. Pushing the database overwrites content created
							on <strong>{detail.sourceWebsite.primaryDomain}</strong> since staging
							was last synchronized (full replacement; partial database merging is not
							performed).
						</p>
						<p className="text-sm">
							Production backup status:{' '}
							{detail.hasRecentProductionBackup ? (
								<strong className="text-emerald-600">
									Verified (
									{new Date(detail.latestProductionBackupAt!).toLocaleString()})
								</strong>
							) : (
								<strong role="alert" className="text-destructive">
									No recent completed production backup found within 72 hours.
									Create a backup before promoting.
								</strong>
							)}
						</p>
						<Field label="Changes to push">
							<SearchableSelect
								value={promoteMode}
								onChange={(e) => setPromoteMode(e.target.value as StagingSyncMode)}
							>
								<option value="files_and_database">Push files and database</option>
								<option value="files_only">Push WordPress files only</option>
								<option value="database_only">Push database only</option>
							</SearchableSelect>
						</Field>
						<Field
							label={`Type ${detail.sourceWebsite.primaryDomain} to confirm overwrite`}
						>
							<Input
								className={inputClass}
								required
								value={confirmDomain}
								onChange={(e) => setConfirmDomain(e.target.value)}
							/>
						</Field>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								checked={ackOverwrite}
								onChange={(e) => setAckOverwrite(e.target.checked)}
							/>
							I confirm production data will be replaced using the selected mode.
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
								? 'Queueing promotion...'
								: 'Push staging to production'}
						</Button>
						{promoteMut.error && <p role="alert">{promoteMut.error.message}</p>}
					</form>
				</Card>

				<Card title="Recent staging operations">
					<DataTable
						empty="No staging operations recorded yet."
						columns={[
							{ key: 'type', label: 'Operation', value: (op) => op.type },
							{
								key: 'status',
								label: 'Status',
								value: (op) => op.status,
								render: (op) => <Badge status={op.status} />,
							},
							{
								key: 'progress',
								label: 'Progress',
								value: (op) => `${op.progress}%`,
							},
							{
								key: 'createdAt',
								label: 'Started',
								value: (op) => new Date(op.createdAt).toLocaleString(),
							},
						]}
						rows={detail.operations}
					/>
				</Card>

				<Card title="Delete staging environment">
					<div className="space-y-3 text-sm">
						<p className="text-muted-foreground">
							Removes this staging container and its Traefik route without touching{' '}
							<strong>{detail.sourceWebsite.primaryDomain}</strong>.
						</p>
						<label className="flex items-center gap-2">
							<Input
								type="checkbox"
								checked={purgeData}
								onChange={(e) => setPurgeData(e.target.checked)}
							/>
							Delete isolated staging files volume
						</label>
						<Field label={`Type ${detail.name} to confirm deletion`}>
							<Input
								className={inputClass}
								value={deleteConfirm}
								onChange={(e) => setDeleteConfirm(e.target.value)}
							/>
						</Field>
						<Button
							type="button"
							variant="outline"
							disabled={busy || lifecycle.isPending || deleteConfirm !== detail.name}
							onClick={() => lifecycle.mutate('delete')}
						>
							Delete staging environment
						</Button>
					</div>
				</Card>
			</div>
		</>
	);
}
