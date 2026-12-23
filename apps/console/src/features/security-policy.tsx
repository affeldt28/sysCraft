import { type SecurityCommand, securityPolicyPresets } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Card, ConfirmPhrasePanel, DataTable, FieldsForm } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview, mutateSecurity } from '@/lib/security.functions';
import { getWebsites } from '@/lib/websites.functions';
import * as m from '@/paraglide/messages';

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
	async function apply(typedPhrase: string) {
		if (!proposal || !selected || typedPhrase !== selected.name) return;
		setBusy(true);
		setError('');
		try {
			unwrap(await mutateSecurity({ data: proposal }));
			setProposal(null);
			await Promise.all([
				client.invalidateQueries({ queryKey: ['security-observation'] }),
				client.invalidateQueries({ queryKey: ['security-websites'] }),
				client.invalidateQueries({ queryKey: ['security-history'] }),
			]);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.sec_policy_op_unavailable());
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
		<Card title={m.sec_policy_title()}>
			{error ? <p role="alert">{error}</p> : null}
			{!websiteId ? (
				<SearchableSelect
					value={serverId}
					onChange={(e) => choose(e.target.value)}
					aria-label={m.sec_policy_server_aria()}
				>
					<option value="">{m.sec_policy_choose_server()}</option>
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
					<p className="my-4 text-sm text-muted-foreground">{m.sec_policy_intro()}</p>
					<SearchableSelect
						aria-label={m.sec_policy_preset_aria()}
						value={preset}
						onChange={(event) => {
							setPreset(event.target.value as typeof preset);
							setProposal(null);
						}}
					>
						<option value="Custom">{m.sec_policy_preset_custom()}</option>
						{Object.keys(securityPolicyPresets).map((name) => (
							<option key={name} value={name}>
								{name}
							</option>
						))}
					</SearchableSelect>
					<p className="my-3 text-sm text-muted-foreground">
						{m.sec_policy_preset_note()}
					</p>
					<FieldsForm
						key={`${selected.serverId}:${existing?.revision ?? 0}:${preset}`}
						title={m.sec_policy_form_title()}
						submit={m.sec_policy_review_submit()}
						successMessage={m.sec_policy_review_ready()}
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
							{ name: 'name', label: m.sec_policy_field_name(), required: true },
							{
								name: 'remediationExclusions',
								label: m.sec_policy_field_remediation_excl(),
							},
							{
								name: 'detectionAllowlist',
								label: m.sec_policy_field_detection_allow(),
							},
							{
								name: 'administrationNetworks',
								label: m.sec_policy_field_admin_nets(),
							},
							{
								name: 'routeAllowlist',
								label: m.sec_policy_field_route_allow(),
							},
							{
								name: 'secureHeaders',
								label: m.sec_policy_field_headers(),
								options: [
									{ value: 'true', label: m.status_enabled() },
									{ value: 'false', label: m.status_disabled() },
								],
							},
							{
								name: 'rateAverage',
								label: m.sec_policy_field_rate_avg(),
								type: 'number',
								min: 0,
								max: 10000,
							},
							{
								name: 'rateBurst',
								label: m.sec_policy_field_rate_burst(),
								type: 'number',
								min: 0,
								max: 20000,
							},
							{
								name: 'remediation',
								label: m.sec_policy_field_remediation(),
								options: [
									{ value: 'true', label: m.status_enabled() },
									{ value: 'false', label: m.status_disabled() },
								],
							},
							{
								name: 'appsec',
								label: m.sec_policy_field_appsec(),
								options: [
									{ value: 'disabled', label: m.status_disabled() },
									{
										value: 'blocking',
										label: m.sec_policy_appsec_blocking(),
									},
								],
							},
							{
								name: 'failure',
								label: m.sec_policy_field_failure(),
								options: [
									{
										value: 'closed',
										label: m.sec_policy_fail_closed(),
									},
									{
										value: 'open',
										label: m.sec_policy_fail_open(),
									},
								],
							},
							{
								name: 'trusted',
								label: m.sec_policy_field_trusted(),
							},
							{
								name: 'all',
								label: m.sec_policy_field_all(),
								options: [
									{ value: 'false', label: m.sec_policy_all_explicit() },
									{
										value: 'true',
										label: m.sec_policy_all_future(),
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
										{m.sec_policy_site_include()}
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
										{m.sec_policy_site_exclude()}
									</label>
								</div>
							))}
						</div>
					</FieldsForm>
					{proposal ? (
						<div className="mt-5 space-y-3">
							<h3>{m.sec_policy_review_heading()}</h3>
							<DataTable
								columns={[
									{
										key: 'field',
										label: m.sec_policy_col_setting(),
										value: (r) => r.field,
									},
									{
										key: 'before',
										label: m.sec_policy_col_current(),
										value: (r) => r.before,
									},
									{
										key: 'after',
										label: m.sec_policy_col_proposed(),
										value: (r) => r.after,
									},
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
											remediationExclusions:
												m.sec_policy_row_remediation_excl(),
											detectionAllowlist: m.sec_policy_row_detection_allow(),
											administrationNetworks: m.sec_policy_row_admin_nets(),
											routeAllowlist: m.sec_policy_row_route_allow(),
										}[field],
										before:
											existing?.policy[field].join(', ') || m.common_none(),
										after: proposal.policy[field].join(', ') || m.common_none(),
									})),
									{
										id: 'headers',
										field: m.sec_policy_row_headers(),
										before: String(existing?.policy.secureHeaders ?? false),
										after: String(proposal.policy.secureHeaders),
									},
									{
										id: 'rate',
										field: m.sec_policy_row_rate(),
										before: `${existing?.policy.rateAverage ?? 0} / ${existing?.policy.rateBurst ?? 0}`,
										after: `${proposal.policy.rateAverage} / ${proposal.policy.rateBurst}`,
									},

									{
										id: 'name',
										field: m.sec_policy_row_name(),
										before: existing?.policy.name ?? m.common_none(),
										after: proposal.policy.name,
									},
									{
										id: 'remediation',
										field: m.sec_policy_row_remediation(),
										before: String(existing?.policy.remediation ?? false),
										after: String(proposal.policy.remediation),
									},
									{
										id: 'appsec',
										field: m.sec_policy_row_appsec(),
										before: existing?.policy.appsec ?? 'disabled',
										after: proposal.policy.appsec,
									},
									{
										id: 'failure',
										field: m.sec_policy_row_failure(),
										before:
											existing?.policy.failurePolicy ??
											m.sec_not_configured(),
										after: proposal.policy.failurePolicy,
									},
									{
										id: 'trust',
										field: m.sec_policy_row_trusted(),
										before:
											existing?.policy.trustedProxyNetworks.join(', ') ||
											m.common_none(),
										after:
											proposal.policy.trustedProxyNetworks.join(', ') ||
											m.common_none(),
									},
									{
										id: 'all',
										field: m.sec_policy_row_all(),
										before: String(existing?.protect_all ?? false),
										after: String(proposal.protectAll),
									},
									{
										id: 'includes',
										field: m.sec_policy_row_includes(),
										before:
											(existing?.protected_sites ?? [])
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || m.common_none(),
										after:
											proposal.protectedSites
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || m.common_none(),
									},
									{
										id: 'exclude',
										field: m.sec_policy_row_exclusions(),
										before:
											(existing?.exclusions ?? [])
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || m.common_none(),
										after:
											proposal.exclusions
												.map(
													(id) =>
														available.find((s) => s.id === id)?.name ??
														id,
												)
												.join(', ') || m.common_none(),
									},
								]}
							/>
							<ConfirmPhrasePanel
								phrase={selected.name}
								acknowledgeLabel={m.sec_policy_ack_restart()}
								confirmLabel={m.sec_policy_apply_submit()}
								cancelLabel={m.common_cancel()}
								pending={busy}
								onCancel={() => setProposal(null)}
								onConfirm={apply}
							/>
						</div>
					) : null}
				</>
			) : (
				<p className="mt-4">{m.sec_policy_empty_state()}</p>
			)}
		</Card>
	);
}
