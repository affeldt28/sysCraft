import { type SecurityCommand, securityPolicyPresets } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview, mutateSecurity } from '@/lib/security.functions';
import { getWebsites } from '@/lib/websites.functions';

type Proposal = Extract<SecurityCommand, { command: 'configure' }>;
export function SecurityPolicyEditor({ websiteId }: { websiteId?: string }) {
	const client = useQueryClient();
	const hosts = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
	});
	const sites = useQuery({
		queryKey: ['security-websites'],
		queryFn: async () => unwrap(await getWebsites()),
	});
	const [serverId, setServerId] = useState('');
	const [preset, setPreset] = useState<keyof typeof securityPolicyPresets | 'Custom'>('Custom');
	const template = preset === 'Custom' ? null : securityPolicyPresets[preset];
	const [proposal, setProposal] = useState<Proposal | null>(null);
	const [confirmation, setConfirmation] = useState('');
	const [acknowledge, setAcknowledge] = useState(false);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const selected = (hosts.data ?? []).find(
		(s) =>
			s.serverId ===
			(websiteId ? sites.data?.find((s) => s.id === websiteId)?.serverId : serverId),
	);
	const existing = selected?.managed?.configuration;
	const [included, setIncluded] = useState<string[]>([]),
		[excluded, setExcluded] = useState<string[]>([]);
	function choose(id: string) {
		setServerId(id);
		setPreset('Custom');
		const current = hosts.data?.find((s) => s.serverId === id)?.managed?.configuration;
		setIncluded(current?.protected_sites ?? []);
		setExcluded(current?.exclusions ?? []);
		setProposal(null);
	}
	async function apply() {
		if (!proposal || !selected || confirmation !== selected.name || !acknowledge) return;
		setBusy(true);
		setError('');
		try {
			unwrap(await mutateSecurity({ data: proposal }));
			setProposal(null);
			setConfirmation('');
			setAcknowledge(false);
			await Promise.all([
				client.invalidateQueries({ queryKey: ['security-observation'] }),
				client.invalidateQueries({ queryKey: ['security-websites'] }),
				client.invalidateQueries({ queryKey: ['security-history'] }),
			]);
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Policy operation unavailable');
		} finally {
			setBusy(false);
		}
	}
	const loaded = useRef('');
	useEffect(() => {
		const version = `${selected?.serverId}:${existing?.revision ?? 0}`;
		if (loaded.current === version) return;
		loaded.current = version;
		setIncluded(existing?.protected_sites ?? []);
		setExcluded(existing?.exclusions ?? []);
		setProposal(null);
	}, [selected?.serverId, existing]);
	const available = (sites.data ?? []).filter((s) => s.serverId === selected?.serverId);
	return (
		<Card title="Managed route security policy">
			{error ? <p role="alert">{error}</p> : null}
			{!websiteId ? (
				<SearchableSelect
					value={serverId}
					onChange={(e) => choose(e.target.value)}
					aria-label="Policy server"
				>
					<option value="">Choose a managed server</option>
					{(hosts.data ?? [])
						.filter((h) => h.managed)
						.map((h) => (
							<option key={h.serverId} value={h.serverId}>
								{h.name}
							</option>
						))}
				</SearchableSelect>
			) : null}
			{selected?.managed ? (
				<>
					<p className="my-4 text-sm text-muted-foreground">
						One shared CrowdSec middleware protects the selected routes. AppSec and
						failure behavior apply to that shared middleware. Explicit exclusions
						override the server default. Changes restart managed Traefik and CrowdSec;
						validate application compatibility before extending coverage. AppSec
						inspects up to 10 MiB per request and blocks unreadable bodies; review
						upload limits before enabling it.
					</p>
					<SearchableSelect
						aria-label="Policy preset"
						value={preset}
						onChange={(event) => {
							setPreset(event.target.value as typeof preset);
							setProposal(null);
						}}
					>
						<option value="Custom">Custom / current configuration</option>
						{Object.keys(securityPolicyPresets).map((name) => (
							<option key={name} value={name}>
								{name}
							</option>
						))}
					</SearchableSelect>
					<p className="my-3 text-sm text-muted-foreground">
						Presets fill the proposal form. Standard and Strict enable AppSec; Strict
						also lowers request limits. Check uploads, forms and administrator workflows
						before applying. Existing trusted networks and exceptions are preserved for
						review.
					</p>
					<FieldsForm
						key={`${selected.serverId}:${existing?.revision ?? 0}:${preset}`}
						title="Propose policy changes"
						submit="Review changes"
						successMessage="Policy proposal ready for review."
						initial={{
							name: template?.name ?? existing?.policy.name ?? 'Basic',
							remediation: String(
								template?.remediation ?? existing?.policy.remediation ?? true,
							),
							appsec: template?.appsec ?? existing?.policy.appsec ?? 'disabled',
							failure:
								template?.failurePolicy ??
								existing?.policy.failurePolicy ??
								'closed',
							trusted: existing?.policy.trustedProxyNetworks.join(', ') ?? '',
							all: String(existing?.protect_all ?? false),
							remediationExclusions:
								existing?.policy.remediationExclusions.join(', ') ?? '',
							detectionAllowlist:
								existing?.policy.detectionAllowlist.join(', ') ?? '',
							administrationNetworks:
								existing?.policy.administrationNetworks.join(', ') ?? '',
							routeAllowlist: existing?.policy.routeAllowlist.join(', ') ?? '',
							secureHeaders: String(
								template?.secureHeaders ?? existing?.policy.secureHeaders ?? true,
							),
							rateAverage: String(
								template?.rateAverage ?? existing?.policy.rateAverage ?? 50,
							),
							rateBurst: String(
								template?.rateBurst ?? existing?.policy.rateBurst ?? 100,
							),
						}}
						fields={[
							{ name: 'name', label: 'Policy name', required: true },
							{
								name: 'remediationExclusions',
								label: 'Remediation exclusions: IP/CIDR entries bypass both IP checks and AppSec',
							},
							{
								name: 'detectionAllowlist',
								label: 'Detection exceptions: suppress new HTTP detections, without removing existing decisions',
							},
							{
								name: 'administrationNetworks',
								label: 'Administration networks: SysCraft will refuse overlapping manual bans',
							},
							{
								name: 'routeAllowlist',
								label: 'Route access restriction: only these IP/CIDR entries may use protected routes (empty disables)',
							},
							{
								name: 'secureHeaders',
								label: 'Safe response headers',
								options: [
									{ value: 'true', label: 'Enabled' },
									{ value: 'false', label: 'Disabled' },
								],
							},
							{
								name: 'rateAverage',
								label: 'Average requests per second (0 disables)',
								type: 'number',
								min: 0,
								max: 10000,
							},
							{
								name: 'rateBurst',
								label: 'Request burst allowance',
								type: 'number',
								min: 0,
								max: 20000,
							},
							{
								name: 'remediation',
								label: 'IP remediation',
								options: [
									{ value: 'true', label: 'Enabled' },
									{ value: 'false', label: 'Disabled' },
								],
							},
							{
								name: 'appsec',
								label: 'AppSec mode',
								options: [
									{ value: 'disabled', label: 'Disabled' },
									{
										value: 'blocking',
										label: 'Blocking (test application compatibility first)',
									},
								],
							},
							{
								name: 'failure',
								label: 'When security services are unavailable',
								options: [
									{
										value: 'closed',
										label: 'Fail closed: deny affected requests',
									},
									{
										value: 'open',
										label: 'Fail open: prioritize availability; cached IP bans may remain',
									},
								],
							},
							{
								name: 'trusted',
								label: 'Verified trusted proxy CIDRs, separated by commas',
							},
							{
								name: 'all',
								label: 'Default for managed websites',
								options: [
									{ value: 'false', label: 'Only explicitly selected websites' },
									{
										value: 'true',
										label: 'All managed websites, including future sites',
									},
								],
							},
						]}
						onSave={async (values) => {
							setProposal({
								command: 'configure',
								idempotencyKey: crypto.randomUUID(),
								serverId: selected.serverId,
								policy: {
									name: values.name!,
									remediationExclusions: (values.remediationExclusions ?? '')
										.split(',')
										.map((s) => s.trim())
										.filter(Boolean),
									detectionAllowlist: (values.detectionAllowlist ?? '')
										.split(',')
										.map((s) => s.trim())
										.filter(Boolean),
									administrationNetworks: (values.administrationNetworks ?? '')
										.split(',')
										.map((s) => s.trim())
										.filter(Boolean),
									routeAllowlist: (values.routeAllowlist ?? '')
										.split(',')
										.map((s) => s.trim())
										.filter(Boolean),
									secureHeaders: values.secureHeaders === 'true',
									rateAverage: Number(values.rateAverage),
									rateBurst: Number(values.rateBurst),
									remediation: values.remediation === 'true',
									appsec: values.appsec as 'disabled' | 'blocking',
									failurePolicy: values.failure as 'open' | 'closed',
									trustedProxyNetworks: (values.trusted ?? '')
										.split(',')
										.map((s) => s.trim())
										.filter(Boolean),
								},
								expectedRevision: existing?.revision ?? 0,
								protectedSites: included,
								exclusions: excluded,
								protectAll: values.all === 'true',
								acknowledgeRestart: true,
							});
							setConfirmation('');
							setAcknowledge(false);
						}}
					>
						<div className="grid gap-2">
							{available.map((site) => (
								<div key={site.id} className="flex flex-wrap gap-4">
									<span>{site.name}</span>
									<label>
										<Input
											type="checkbox"
											checked={included.includes(site.id)}
											onChange={(e) =>
												setIncluded(
													e.target.checked
														? [...included, site.id]
														: included.filter((id) => id !== site.id),
												)
											}
										/>{' '}
										Include explicitly
									</label>
									<label>
										<Input
											type="checkbox"
											checked={excluded.includes(site.id)}
											onChange={(e) =>
												setExcluded(
													e.target.checked
														? [...excluded, site.id]
														: excluded.filter((id) => id !== site.id),
												)
											}
										/>{' '}
										Exclude from security middleware
									</label>
								</div>
							))}
						</div>
					</FieldsForm>
					{proposal ? (
						<div className="mt-5 space-y-3">
							<h3>Review proposed change</h3>
							<DataTable
								columns={[
									{ key: 'field', label: 'Setting', value: (r) => r.field },
									{ key: 'before', label: 'Current', value: (r) => r.before },
									{ key: 'after', label: 'Proposed', value: (r) => r.after },
								]}
								rows={[
									...(
										[
											'remediationExclusions',
											'detectionAllowlist',
											'administrationNetworks',
											'routeAllowlist',
										] as const
									).map((field) => ({
										id: field,
										field: {
											remediationExclusions: 'Remediation exclusions',
											detectionAllowlist: 'Detection exceptions',
											administrationNetworks: 'Administration networks',
											routeAllowlist: 'Route access restrictions',
										}[field],
										before: existing?.policy[field].join(', ') || 'None',
										after: proposal.policy[field].join(', ') || 'None',
									})),
									{
										id: 'headers',
										field: 'Safe headers',
										before: String(existing?.policy.secureHeaders ?? false),
										after: String(proposal.policy.secureHeaders),
									},
									{
										id: 'rate',
										field: 'Request rate / burst',
										before: `${existing?.policy.rateAverage ?? 0} / ${existing?.policy.rateBurst ?? 0}`,
										after: `${proposal.policy.rateAverage} / ${proposal.policy.rateBurst}`,
									},

									{
										id: 'name',
										field: 'Policy',
										before: existing?.policy.name ?? 'None',
										after: proposal.policy.name,
									},
									{
										id: 'remediation',
										field: 'IP remediation',
										before: String(existing?.policy.remediation ?? false),
										after: String(proposal.policy.remediation),
									},
									{
										id: 'appsec',
										field: 'AppSec',
										before: existing?.policy.appsec ?? 'disabled',
										after: proposal.policy.appsec,
									},
									{
										id: 'failure',
										field: 'Failure policy',
										before: existing?.policy.failurePolicy ?? 'Not configured',
										after: proposal.policy.failurePolicy,
									},
									{
										id: 'trust',
										field: 'Trusted proxy networks',
										before:
											existing?.policy.trustedProxyNetworks.join(', ') ||
											'None',
										after:
											proposal.policy.trustedProxyNetworks.join(', ') ||
											'None',
									},
									{
										id: 'all',
										field: 'Protect future websites by default',
										before: String(existing?.protect_all ?? false),
										after: String(proposal.protectAll),
									},
									{
										id: 'includes',
										field: 'Explicit websites',
										before:
											(existing?.protected_sites ?? [])
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || 'None',
										after:
											proposal.protectedSites
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || 'None',
									},
									{
										id: 'exclude',
										field: 'Exclusions',
										before:
											(existing?.exclusions ?? [])
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || 'None',
										after:
											proposal.exclusions
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || 'None',
									},
								]}
							/>
							<label className="block">
								Type {selected.name} to confirm
								<Input
									className="mt-2 block rounded border px-3 py-2"
									value={confirmation}
									onChange={(e) => setConfirmation(e.target.value)}
								/>
							</label>
							<label className="block">
								<Input
									type="checkbox"
									checked={acknowledge}
									onChange={(e) => setAcknowledge(e.target.checked)}
								/>{' '}
								I approve service restarts and have recovery access outside
								SysCraft.
							</label>
							<Button
								disabled={busy || !acknowledge || confirmation !== selected.name}
								onClick={() => void apply()}
							>
								Apply reviewed policy
							</Button>
							<Button variant="outline" onClick={() => setProposal(null)}>
								Cancel
							</Button>
						</div>
					) : null}
				</>
			) : (
				<p className="mt-4">
					Install and verify a managed CrowdSec service before assigning route protection.
				</p>
			)}
		</Card>
	);
}
