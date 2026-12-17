import { builtInPhpVersions, defaultPhpVersion, type WebsiteRuntime } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, FormField, INPUT_CLASS, NavLink } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { formatBytes, formatDateTime } from '@/lib/format';
import { getLiveContainer } from '@/lib/infrastructure.functions';
import { unwrap } from '@/lib/providers';
import { getWebsite, inspectWebsiteDns, inspectWebsiteTls } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';
import { PhpOverrideMark } from '../php-management';

export const defaults: WebsiteRuntime = {
	type: 'wordpress',
	version_policy: 'stable',
	php: {
		version: defaultPhpVersion,
		memory_mib: 128,
		upload_mib: 64,
		execution_seconds: 60,
		opcache: true,
	},
	cpu_cores: 1,
	memory_mib: 512,
	restart_policy: 'unless-stopped',
};

export function RuntimeFields({
	value,
	onChange,
	onPhpVersionChange,
	phpOverrideLabel,
	versions,
}: {
	versions?: readonly string[];
	phpOverrideLabel?: string;
	value: WebsiteRuntime;
	onPhpVersionChange?: (version: WebsiteRuntime['php']['version']) => void;
	onChange: (value: WebsiteRuntime) => void;
}) {
	return (
		<div className="grid sm:grid-cols-2 gap-4">
			<FormField
				label={
					<span className="inline-flex items-center gap-2">
						{m.php_version_label()}
						{phpOverrideLabel && <PhpOverrideMark label={phpOverrideLabel} />}
					</span>
				}
			>
				<SearchableSelect
					aria-label={m.php_version_label()}
					value={value.php.version}
					onChange={(e) => {
						const version = e.target.value as WebsiteRuntime['php']['version'];
						onPhpVersionChange?.(version);
						onChange({ ...value, php: { ...value.php, version } });
					}}
				>
					{[...new Set([...(versions ?? builtInPhpVersions), value.php.version])].map(
						(version) => (
							<option key={version} value={version}>
								PHP {version}
							</option>
						),
					)}
				</SearchableSelect>
			</FormField>
			{(
				[
					{
						key: 'memory_mib',
						label: m.runtime_container_memory(),
						min: 256,
						max: 16384,
					},
					{ key: 'cpu_cores', label: m.runtime_cpu_cores(), min: 0.1, max: 16 },
				] as const
			).map((f) => (
				<FormField key={f.key} label={f.label}>
					<Input
						className={INPUT_CLASS}
						type="number"
						step={f.key === 'cpu_cores' ? 0.1 : 1}
						min={f.min}
						max={f.max}
						required
						value={value[f.key]}
						onChange={(e) => onChange({ ...value, [f.key]: Number(e.target.value) })}
					/>
				</FormField>
			))}
			{(
				[
					{ key: 'memory_mib', label: m.runtime_php_memory(), min: 32, max: 2048 },
					{ key: 'upload_mib', label: m.runtime_upload_limit(), min: 2, max: 512 },
					{
						key: 'execution_seconds',
						label: m.runtime_exec_timeout(),
						min: 30,
						max: 300,
					},
				] as const
			).map((f) => (
				<FormField key={f.key} label={f.label}>
					<Input
						className={INPUT_CLASS}
						type="number"
						min={f.min}
						max={f.max}
						required
						value={value.php[f.key]}
						onChange={(e) =>
							onChange({
								...value,
								php: { ...value.php, [f.key]: Number(e.target.value) },
							})
						}
					/>
				</FormField>
			))}
			<FormField label={m.runtime_restart_policy()}>
				<SearchableSelect
					value={value.restart_policy}
					onChange={(e) =>
						onChange({
							...value,
							restart_policy: e.target.value as WebsiteRuntime['restart_policy'],
						})
					}
				>
					{['unless-stopped', 'always', 'on-failure', 'no'].map((v) => (
						<option key={v} value={v}>
							{v}
						</option>
					))}
				</SearchableSelect>
			</FormField>
			<label className="text-sm">
				<Input
					type="checkbox"
					checked={value.php.opcache}
					onChange={(e) =>
						onChange({ ...value, php: { ...value.php, opcache: e.target.checked } })
					}
				/>{' '}
				{m.runtime_enable_opcache()}
			</label>
		</div>
	);
}

export function WebsiteUsage({
	serverId,
	containerId,
	metric,
}: {
	serverId: string;
	containerId?: string | null;
	metric?: 'cpu' | 'memory';
}) {
	const query = useQuery({
		queryKey: ['website-usage', serverId, containerId],
		enabled: !!containerId,
		queryFn: async () =>
			unwrap(await getLiveContainer({ data: { serverId, id: containerId! } })),
		refetchInterval: 15000,
	});
	const stats = query.data?.stats;
	if (query.error) return <span title={query.error.message}>{m.common_unavailable()}</span>;
	const cpu =
		stats?.cpu_percent == null ? m.common_unavailable() : `${stats.cpu_percent.toFixed(1)}%`;
	const memory =
		stats?.memory_used_bytes == null
			? m.common_unavailable()
			: formatBytes(stats.memory_used_bytes, { unit: 'MiB' });
	return metric === 'cpu' ? (
		<span>{cpu}</span>
	) : metric === 'memory' ? (
		<span>{memory}</span>
	) : (
		<Card title={m.runtime_resource_usage()}>
			<p>{m.runtime_usage_cpu({ value: cpu })}</p>
			<p>{m.runtime_usage_memory({ value: memory })}</p>
			<p className="text-xs text-muted-foreground">{m.runtime_usage_note()}</p>
		</Card>
	);
}

export type WebsiteDomain = NonNullable<
	Awaited<ReturnType<typeof getWebsite>>['data']
>['domains'][number];

function getDnsStatus(key: 'resolved' | 'no_data' | 'not_found' | 'timeout' | 'unavailable') {
	switch (key) {
		case 'resolved':
			return m.dns_resolved();
		case 'no_data':
			return m.dns_no_data();
		case 'not_found':
			return m.dns_not_found();
		case 'timeout':
			return m.dns_timeout();
		case 'unavailable':
			return m.dns_unavailable();
	}
}

export type RouteStatusKey =
	| 'enabled'
	| 'disabled'
	| 'missing'
	| 'mismatched'
	| 'stopped'
	| 'not_installed'
	| 'unavailable';

export function getRouteLabel(status: RouteStatusKey = 'unavailable'): string {
	switch (status) {
		case 'enabled':
			return m.route_enabled();
		case 'disabled':
			return m.route_disabled();
		case 'missing':
			return m.route_missing();
		case 'mismatched':
			return m.route_mismatched();
		case 'stopped':
			return m.route_stopped();
		case 'not_installed':
			return m.route_not_installed();
		case 'unavailable':
			return m.route_unavailable();
	}
}

export function DomainDns({
	siteId,
	serverId,
	domain,
	routeStatus,
	routingPending,
	onRemove,
	onPromote,
	tls,
	redirect,
	redirectTarget,
	redirectDestinations,
	onCrossSiteRedirect,
	onRedirectChange,
	canRequestCertificate,
	onTlsChange,
	primaryHttps,
	onCanonicalChange,
	routeChangePending,
}: {
	siteId: string;
	serverId: string;
	domain: WebsiteDomain;
	routeStatus?: RouteStatusKey;
	routingPending: boolean;
	onRemove?: () => void;
	onPromote?: (permanent?: boolean) => void;
	tls?: 'configured' | 'degraded' | null;
	redirect?: 'permanent' | 'temporary' | null;
	redirectTarget?: string | null;
	redirectDestinations: { id: string; name: string; primaryDomain: string }[];
	onCrossSiteRedirect: (target: string, permanent: boolean) => void;
	onRedirectChange?: (permanent: boolean | null) => void;
	canRequestCertificate?: boolean;
	onTlsChange: (action: 'request_certificate' | 'disable_tls') => void;
	primaryHttps: boolean;
	onCanonicalChange?: (https: boolean) => void;
	routeChangePending: boolean;
}) {
	const [destination, setDestination] = useState('');
	const [permanent, setPermanent] = useState(false);
	const [formerPrimary, setFormerPrimary] = useState('keep');
	const client = useQueryClient();
	const inspection = useMutation({
		mutationFn: async () =>
			unwrap(
				await inspectWebsiteDns({ data: { websiteId: siteId, hostname: domain.hostname } }),
			),
		onSuccess: () => client.invalidateQueries({ queryKey: ['website', siteId] }),
	});
	const certificate = useMutation({
		mutationFn: async () =>
			unwrap(
				await inspectWebsiteTls({ data: { websiteId: siteId, hostname: domain.hostname } }),
			),
	});
	const latestCertificate = [certificate.data, domain.certificateInspection]
		.filter((item) => item != null)
		.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];

	const result = inspection.data ?? domain.dnsInspection;
	return (
		<section className="space-y-2 border-t py-3">
			<h3 className="break-all font-medium">
				{domain.hostname}
				{domain.primary ? m.domain_primary_suffix() : ''}
			</h3>
			<p className="text-sm">
				{routingPending ? m.domain_checking_routing() : getRouteLabel(routeStatus)}
			</p>
			<Button
				variant="outline"
				disabled={inspection.isPending}
				onClick={() => inspection.mutate()}
			>
				{inspection.isPending ? m.domain_checking_dns() : m.domain_inspect_dns()}
			</Button>
			{tls && (
				<p className="text-sm">
					{tls === 'configured' ? m.domain_tls_configured() : m.domain_tls_degraded()}
				</p>
			)}
			{canRequestCertificate && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('request_certificate')}
				>
					{m.domain_request_cert()}
				</Button>
			)}
			{tls && !primaryHttps && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('disable_tls')}
				>
					{m.domain_disable_tls()}
				</Button>
			)}
			{onCanonicalChange && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onCanonicalChange(!primaryHttps)}
				>
					{primaryHttps ? m.domain_use_http() : m.domain_use_https()}
				</Button>
			)}
			{tls === 'configured' && (
				<div className="space-y-2 py-2 text-sm">
					<Button
						variant="outline"
						disabled={certificate.isPending}
						onClick={() => certificate.mutate()}
					>
						{certificate.isPending ? m.domain_checking_cert() : m.domain_inspect_cert()}
					</Button>
					{certificate.error && <p role="alert">{certificate.error.message}</p>}
					{!latestCertificate && (
						<p>
							{domain.certificateCheckClaimedAt
								? m.domain_cert_unknown()
								: m.domain_cert_pending()}
						</p>
					)}
					{!latestCertificate?.endpoints.some(
						({ status }) => status === 'active' || status === 'expiring',
					) && (
						<NavLink href={`/proxy/${serverId}`} className="underline">
							{m.domain_view_traefik_acme()}
						</NavLink>
					)}
					{latestCertificate && (
						<>
							<p>
								{m.domain_checked_at({
									time: formatDateTime(latestCertificate.checkedAt),
								})}
							</p>
							{latestCertificate.endpoints.length === 0 && (
								<p>{m.domain_no_public_endpoint()}</p>
							)}
							{latestCertificate.endpoints.map((endpoint) => (
								<p key={endpoint.address} className="wrap-break-word">
									{endpoint.address} · {endpoint.status}
									{endpoint.expiresAt &&
										m.domain_endpoint_expires({
											time: formatDateTime(endpoint.expiresAt),
										})}
								</p>
							))}
							{latestCertificate.omitted > 0 && (
								<p>
									{m.domain_additional_omitted({
										count: latestCertificate.omitted,
									})}
								</p>
							)}
						</>
					)}
				</div>
			)}
			{onRedirectChange && (
				<div className="flex flex-wrap items-center gap-2 py-2 text-sm">
					{redirect && (
						<p>
							{m.domain_redirect_summary({
								redirect,
								target: redirectTarget ?? m.domain_redirect_primary_target(),
							})}
						</p>
					)}
					{redirect !== 'temporary' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(false)}
						>
							{m.domain_set_temp_redirect()}
						</Button>
					)}
					{redirect !== 'permanent' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(true)}
						>
							{m.domain_set_perm_redirect()}
						</Button>
					)}
					{redirect && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(null)}
						>
							{m.domain_clear_redirect()}
						</Button>
					)}
				</div>
			)}
			{onRedirectChange && redirectDestinations.length > 0 && (
				<form
					className="space-y-2 py-2 text-sm"
					onSubmit={(event) => {
						event.preventDefault();
						onCrossSiteRedirect(destination, permanent);
					}}
				>
					<FormField label={m.domain_redirect_dest_site()}>
						<SearchableSelect
							value={destination}
							onChange={(event) => setDestination(event.target.value)}
							required
						>
							<option value="">{m.domain_select_website()}</option>
							{redirectDestinations.map((site) => (
								<option key={site.id} value={site.id}>
									{site.name} · {site.primaryDomain}
								</option>
							))}
						</SearchableSelect>
					</FormField>
					<label className="flex items-center gap-2">
						<Input
							type="checkbox"
							checked={permanent}
							onChange={(event) => setPermanent(event.target.checked)}
						/>
						{m.domain_permanent_redirect()}
					</label>
					<Button
						type="submit"
						variant="outline"
						disabled={routeChangePending || !destination}
					>
						{m.domain_set_cross_site_redirect()}
					</Button>
				</form>
			)}
			{onPromote && (
				<FormField label={m.domain_former_primary_routing()}>
					<SearchableSelect
						value={formerPrimary}
						onChange={(event) => setFormerPrimary(event.target.value)}
					>
						<option value="keep">{m.domain_keep_old()}</option>
						<option value="temporary">{m.domain_redirect_temp()}</option>
						<option value="permanent">{m.domain_redirect_perm()}</option>
					</SearchableSelect>
				</FormField>
			)}
			{onPromote && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={m.domain_make_primary_aria({ hostname: domain.hostname })}
					onClick={() =>
						onPromote(
							formerPrimary === 'keep' ? undefined : formerPrimary === 'permanent',
						)
					}
				>
					{m.domain_make_primary()}
				</Button>
			)}
			{onRemove && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={m.domain_remove_alias_aria({ hostname: domain.hostname })}
					onClick={onRemove}
				>
					{m.domain_remove_alias()}
				</Button>
			)}
			{inspection.error && <p role="alert">{inspection.error.message}</p>}
			{result && (
				<div className="space-y-2 wrap-break-word text-sm">
					<p>
						{m.domain_checked_prefix()}
						<time dateTime={result.checkedAt}>{formatDateTime(result.checkedAt)}</time>
					</p>
					<dl className="grid gap-1">
						{(['a', 'aaaa', 'cname'] as const).map((k) => (
							<div key={k}>
								<dt className="inline font-medium">{k.toUpperCase()} </dt>
								<dd className="inline">
									{result.observed[k].records.join(', ') ||
										getDnsStatus(result.observed[k].status)}
								</dd>
							</div>
						))}
					</dl>
					<p>{m.domain_expected_endpoint({ endpoint: result.expected.endpoint })}</p>
					<p>
						{m.domain_expected_addresses({
							addresses:
								result.expected.addresses.join(', ') ||
								m.domain_expected_addresses_unavailable(),
						})}
					</p>
					{(['a', 'aaaa'] as const).map((k) => {
						const record = result.expected[k];
						return record && record.status !== 'resolved' ? (
							<p key={k}>
								{m.domain_endpoint_lookup({
									record: k.toUpperCase(),
									status: getDnsStatus(record.status),
								})}
							</p>
						) : null;
					})}
					<p>
						{m.domain_matching_addresses({
							addresses:
								result.matchedAddresses.join(', ') || m.domain_matching_none(),
						})}
					</p>
					<p className="text-muted-foreground">{m.domain_dns_disclaimer()}</p>
				</div>
			)}
		</section>
	);
}
