import { builtInPhpVersions, defaultPhpVersion, type WebsiteRuntime } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, FormField, INPUT_CLASS, NavLink } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { formatBytes } from '@/lib/format';
import { getLiveContainer } from '@/lib/infrastructure.functions';
import { unwrap } from '@/lib/providers';
import { getWebsite, inspectWebsiteDns, inspectWebsiteTls } from '@/lib/websites.functions';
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
						PHP version
						{phpOverrideLabel && <PhpOverrideMark label={phpOverrideLabel} />}
					</span>
				}
			>
				<SearchableSelect
					aria-label="PHP version"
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
					{ key: 'memory_mib', label: 'Container memory (MiB)', min: 256, max: 16384 },
					{ key: 'cpu_cores', label: 'CPU cores', min: 0.1, max: 16 },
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
					{ key: 'memory_mib', label: 'PHP memory (MiB)', min: 32, max: 2048 },
					{ key: 'upload_mib', label: 'Upload limit (MiB)', min: 2, max: 512 },
					{
						key: 'execution_seconds',
						label: 'Execution timeout (seconds)',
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
			<FormField label="Restart policy">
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
				Enable OPcache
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
	if (query.error) return <span title={query.error.message}>Unavailable</span>;
	const cpu = stats?.cpu_percent == null ? 'Unavailable' : `${stats.cpu_percent.toFixed(1)}%`;
	const memory =
		stats?.memory_used_bytes == null
			? 'Unavailable'
			: formatBytes(stats.memory_used_bytes, { unit: 'MiB' });
	return metric === 'cpu' ? (
		<span>{cpu}</span>
	) : metric === 'memory' ? (
		<span>{memory}</span>
	) : (
		<Card title="Resource usage">
			<p>CPU: {cpu}</p>
			<p>Memory: {memory}</p>
			<p className="text-xs text-muted-foreground">
				Measured from the website runtime. Refreshes every 15 seconds.
			</p>
		</Card>
	);
}

export type WebsiteDomain = NonNullable<
	Awaited<ReturnType<typeof getWebsite>>['data']
>['domains'][number];

const dnsStatus = {
	resolved: 'Resolved',
	no_data: 'No records',
	not_found: 'DNS name not found',
	timeout: 'Resolver timed out',
	unavailable: 'Resolver unavailable',
};

export const routeLabels = {
	enabled: 'Enabled in Traefik',
	disabled: 'Router disabled',
	missing: 'Hostname missing from managed router',
	mismatched: 'Managed router configuration differs',
	stopped: 'Traefik stopped',
	not_installed: 'Traefik is not installed',
	unavailable: 'Routing observation unavailable',
};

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
	routeStatus?: keyof typeof routeLabels;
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
				{domain.primary ? ' · Primary' : ''}
			</h3>
			<p className="text-sm">
				{routingPending
					? 'Checking local routing…'
					: routeLabels[routeStatus ?? 'unavailable']}
			</p>
			<Button
				variant="outline"
				disabled={inspection.isPending}
				onClick={() => inspection.mutate()}
			>
				{inspection.isPending ? 'Checking DNS…' : 'Inspect DNS'}
			</Button>
			{tls && (
				<p className="text-sm">
					{tls === 'configured' ? 'ACME route configured.' : 'HTTPS router degraded.'}
				</p>
			)}
			{canRequestCertificate && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('request_certificate')}
				>
					Request certificate
				</Button>
			)}
			{tls && !primaryHttps && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onTlsChange('disable_tls')}
				>
					Disable TLS route
				</Button>
			)}
			{onCanonicalChange && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					onClick={() => onCanonicalChange(!primaryHttps)}
				>
					{primaryHttps ? 'Use HTTP for WordPress' : 'Use HTTPS for WordPress'}
				</Button>
			)}
			{tls === 'configured' && (
				<div className="space-y-2 py-2 text-sm">
					<Button
						variant="outline"
						disabled={certificate.isPending}
						onClick={() => certificate.mutate()}
					>
						{certificate.isPending ? 'Checking certificate…' : 'Inspect certificate'}
					</Button>
					{certificate.error && <p role="alert">{certificate.error.message}</p>}
					{!latestCertificate && (
						<p>
							{domain.certificateCheckClaimedAt
								? 'Certificate status unknown.'
								: 'Certificate check pending.'}
						</p>
					)}
					{!latestCertificate?.endpoints.some(
						({ status }) => status === 'active' || status === 'expiring',
					) && (
						<NavLink href={`/proxy/${serverId}`} className="underline">
							View Traefik logs for ACME challenge details
						</NavLink>
					)}
					{latestCertificate && (
						<>
							<p>Checked {new Date(latestCertificate.checkedAt).toLocaleString()}</p>
							{latestCertificate.endpoints.length === 0 && (
								<p>No matching public endpoint was available to check.</p>
							)}
							{latestCertificate.endpoints.map((endpoint) => (
								<p key={endpoint.address} className="wrap-break-word">
									{endpoint.address} · {endpoint.status}
									{endpoint.expiresAt &&
										` · Expires ${new Date(endpoint.expiresAt).toLocaleString()}`}
								</p>
							))}
							{latestCertificate.omitted > 0 && (
								<p>
									{latestCertificate.omitted} additional endpoints were not
									checked.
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
							HTTP {redirect} redirect to {redirectTarget ?? 'the primary domain'}.
						</p>
					)}
					{redirect !== 'temporary' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(false)}
						>
							Set temporary HTTP redirect
						</Button>
					)}
					{redirect !== 'permanent' && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(true)}
						>
							Set permanent HTTP redirect
						</Button>
					)}
					{redirect && (
						<Button
							variant="outline"
							disabled={routeChangePending}
							onClick={() => onRedirectChange(null)}
						>
							Clear HTTP redirect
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
					<FormField label="Redirect destination website">
						<SearchableSelect
							value={destination}
							onChange={(event) => setDestination(event.target.value)}
							required
						>
							<option value="">Select a website</option>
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
						Permanent redirect
					</label>
					<Button
						type="submit"
						variant="outline"
						disabled={routeChangePending || !destination}
					>
						Set cross-site HTTP redirect
					</Button>
				</form>
			)}
			{onPromote && (
				<FormField label="Former primary HTTP routing">
					<SearchableSelect
						value={formerPrimary}
						onChange={(event) => setFormerPrimary(event.target.value)}
					>
						<option value="keep">Keep serving the old address</option>
						<option value="temporary">Redirect temporarily</option>
						<option value="permanent">Redirect permanently</option>
					</SearchableSelect>
				</FormField>
			)}
			{onPromote && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={`Make ${domain.hostname} primary`}
					onClick={() =>
						onPromote(
							formerPrimary === 'keep' ? undefined : formerPrimary === 'permanent',
						)
					}
				>
					Make primary
				</Button>
			)}
			{onRemove && (
				<Button
					className="ml-2"
					variant="outline"
					disabled={routeChangePending}
					aria-label={`Remove alias ${domain.hostname}`}
					onClick={onRemove}
				>
					Remove alias
				</Button>
			)}
			{inspection.error && <p role="alert">{inspection.error.message}</p>}
			{result && (
				<div className="space-y-2 wrap-break-word text-sm">
					<p>
						Checked{' '}
						<time dateTime={result.checkedAt}>
							{new Date(result.checkedAt).toLocaleString()}
						</time>
					</p>
					<dl className="grid gap-1">
						{(['a', 'aaaa', 'cname'] as const).map((k) => (
							<div key={k}>
								<dt className="inline font-medium">{k.toUpperCase()} </dt>
								<dd className="inline">
									{result.observed[k].records.join(', ') ||
										dnsStatus[result.observed[k].status]}
								</dd>
							</div>
						))}
					</dl>
					<p>Expected endpoint {result.expected.endpoint}</p>
					<p>
						Expected addresses {result.expected.addresses.join(', ') || 'unavailable'}
					</p>
					{(['a', 'aaaa'] as const).map((k) => {
						const record = result.expected[k];
						return record && record.status !== 'resolved' ? (
							<p key={k}>
								Endpoint {k.toUpperCase()} lookup · {dnsStatus[record.status]}
							</p>
						) : null;
					})}
					<p>
						Matching addresses {result.matchedAddresses.join(', ') || 'none observed'}
					</p>
					<p className="text-muted-foreground">
						DNS records describe resolution. Domain ownership is unverified.
					</p>
				</div>
			)}
		</section>
	);
}
