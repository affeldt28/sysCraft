import type {
	EnvironmentAccessMode,
	EnvironmentType,
	PublicEnvironmentVariable,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Badge, Card, DataTable, FormField, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import {
	applyWebsiteEnvironment,
	deleteEnvironmentVariable,
	getWebsiteEnvironments,
	upsertEnvironmentVariable,
	upsertWebsiteEnvironment,
} from '@/lib/environments.functions';
import { unwrap } from '@/lib/providers';
import { getWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';

export function WebsiteEnvironmentsTab({ id }: { id: string }) {
	const cache = useQueryClient();
	const siteQuery = useQuery({
		queryKey: ['website', id],
		queryFn: async () => unwrap(await getWebsite({ data: id })),
	});
	const envsQuery = useQuery({
		queryKey: ['website-environments', id],
		queryFn: async () => unwrap(await getWebsiteEnvironments({ data: id })),
	});

	const [selectedName, setSelectedName] = useState<EnvironmentType>('production');
	const [label, setLabel] = useState('Production');
	const [domainsText, setDomainsText] = useState('');
	const [cpuCores, setCpuCores] = useState('1');
	const [memoryMib, setMemoryMib] = useState('512');
	const [accessMode, setAccessMode] = useState<EnvironmentAccessMode>('public');
	const [allowedCidrsText, setAllowedCidrsText] = useState('');
	const [autoDeployBranch, setAutoDeployBranch] = useState('');

	const [varKey, setVarKey] = useState('');
	const [varValue, setVarValue] = useState('');
	const [varIsSecret, setVarIsSecret] = useState(false);

	const envs = envsQuery.data ?? [];
	const current = envs.find((e) => e.name === selectedName) ?? null;

	useEffect(() => {
		if (!current) {
			setLabel(selectedName[0]!.toUpperCase() + selectedName.slice(1));
			setDomainsText('');
			setCpuCores('1');
			setMemoryMib('512');
			setAccessMode('public');
			setAllowedCidrsText('');
			setAutoDeployBranch('');
			return;
		}
		setLabel(current.label);
		setDomainsText(current.domains.join(', '));
		setCpuCores(current.cpuCores != null ? String(current.cpuCores) : '1');
		setMemoryMib(current.memoryMib != null ? String(current.memoryMib) : '512');
		setAccessMode(current.accessMode);
		setAllowedCidrsText(current.allowedCidrs.join(', '));
		setAutoDeployBranch(current.autoDeployBranch ?? '');
	}, [current, selectedName]);

	const saveEnv = useMutation({
		mutationFn: async () => {
			const domains = domainsText
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
			const allowedCidrs = allowedCidrsText
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
			return unwrap(
				await upsertWebsiteEnvironment({
					data: {
						websiteId: id,
						name: selectedName,
						label: label.trim() || selectedName,
						domains,
						cpuCores: Number(cpuCores) || undefined,
						memoryMib: Number(memoryMib) || undefined,
						accessMode,
						allowedCidrs,
						autoDeployBranch: autoDeployBranch.trim() || undefined,
					},
				}),
			);
		},
		onSuccess: () => cache.invalidateQueries({ queryKey: ['website-environments', id] }),
	});

	const saveVar = useMutation({
		mutationFn: async () => {
			if (!current) throw new Error(m.env_err_save_first());
			return unwrap(
				await upsertEnvironmentVariable({
					data: {
						environmentId: current.id,
						key: varKey.trim(),
						value: varValue,
						isSecret: varIsSecret,
					},
				}),
			);
		},
		onSuccess: () => {
			setVarKey('');
			setVarValue('');
			setVarIsSecret(false);
			return cache.invalidateQueries({ queryKey: ['website-environments', id] });
		},
	});

	const removeVar = useMutation({
		mutationFn: async (variableId: string) =>
			unwrap(await deleteEnvironmentVariable({ data: variableId })),
		onSuccess: () => cache.invalidateQueries({ queryKey: ['website-environments', id] }),
	});

	const applyRuntime = useMutation({
		mutationFn: async () => {
			if (!current) throw new Error(m.env_err_select_configured());
			return unwrap(
				await applyWebsiteEnvironment({
					data: {
						idempotencyKey: crypto.randomUUID(),
						environmentId: current.id,
					},
				}),
			);
		},
		onSuccess: () =>
			Promise.all([
				cache.invalidateQueries({ queryKey: ['website-environments', id] }),
				cache.invalidateQueries({ queryKey: ['website', id] }),
			]),
	});

	const site = siteQuery.data;
	const isGit = Boolean(site?.runtime.git);

	return (
		<>
			<PageHeader
				title={site ? m.env_tab_title_named({ name: site.name }) : m.nav_environments()}
				description={site ? m.env_tab_desc({ domain: site.primaryDomain }) : undefined}
			>
				{current && (
					<Button
						type="button"
						disabled={applyRuntime.isPending}
						onClick={() => applyRuntime.mutate()}
					>
						{applyRuntime.isPending
							? m.env_applying()
							: current.pendingRestart
								? m.env_apply_restart()
								: m.env_reapply()}
					</Button>
				)}
			</PageHeader>
			<WebsiteTabs id={id} siteType={site?.type} active="environments" />

			{(siteQuery.error ||
				envsQuery.error ||
				saveEnv.error ||
				saveVar.error ||
				removeVar.error ||
				applyRuntime.error) && (
				<p
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
					role="alert"
				>
					{
						(
							siteQuery.error ??
							envsQuery.error ??
							saveEnv.error ??
							saveVar.error ??
							removeVar.error ??
							applyRuntime.error
						)?.message
					}
				</p>
			)}

			{current?.pendingRestart && (
				<div
					role="status"
					className="mb-4 rounded-md border border-warning/30 bg-warning-surface px-4 py-3 text-sm"
				>
					{m.env_pending_restart_prefix()}
					<strong>{current.label}</strong>
					{m.env_pending_restart_suffix()}
				</div>
			)}

			<div className="mb-5 grid gap-5 lg:grid-cols-2">
				<Card title={m.env_profile_title()}>
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveEnv.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.env_scope()}>
								<SearchableSelect
									value={selectedName}
									onChange={(e) =>
										setSelectedName(e.target.value as EnvironmentType)
									}
								>
									<option value="production">{m.env_scope_production()}</option>
									<option value="staging">{m.staging_type_staging()}</option>
									<option value="development">
										{m.staging_type_development()}
									</option>
								</SearchableSelect>
							</FormField>
							<FormField label={m.env_display_label()}>
								<Input
									required
									value={label}
									onChange={(e) => setLabel(e.target.value)}
								/>
							</FormField>
						</div>
						<FormField label={m.env_associated_domains()}>
							<Input
								value={domainsText}
								onChange={(e) => setDomainsText(e.target.value)}
								placeholder="app.example.com"
							/>
						</FormField>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.env_cpu_limit()}>
								<Input
									type="number"
									step="0.1"
									min={0.1}
									max={16}
									value={cpuCores}
									onChange={(e) => setCpuCores(e.target.value)}
								/>
							</FormField>
							<FormField label={m.env_memory_limit()}>
								<Input
									type="number"
									min={256}
									max={16384}
									value={memoryMib}
									onChange={(e) => setMemoryMib(e.target.value)}
								/>
							</FormField>
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.staging_field_access()}>
								<SearchableSelect
									value={accessMode}
									onChange={(e) =>
										setAccessMode(e.target.value as EnvironmentAccessMode)
									}
								>
									<option value="public">{m.env_access_public()}</option>
									<option value="basic_auth">{m.env_access_basic()}</option>
									<option value="ip_allowlist">{m.env_access_ip()}</option>
									<option value="basic_auth_and_ip">{m.env_access_both()}</option>
								</SearchableSelect>
							</FormField>
							<FormField label={m.staging_allowed_cidrs()}>
								<Input
									value={allowedCidrsText}
									onChange={(e) => setAllowedCidrsText(e.target.value)}
									placeholder="203.0.113.0/24"
								/>
							</FormField>
						</div>
						{isGit && (
							<FormField label={m.env_tracked_branch()}>
								<Input
									value={autoDeployBranch}
									onChange={(e) => setAutoDeployBranch(e.target.value)}
									placeholder="main"
								/>
							</FormField>
						)}
						<Button type="submit" disabled={saveEnv.isPending}>
							{saveEnv.isPending ? m.common_saving() : m.env_save_profile()}
						</Button>
					</form>
				</Card>

				<Card title={m.env_add_var_title()}>
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveVar.mutate();
						}}
					>
						<FormField label={m.env_var_key_label()}>
							<Input
								required
								value={varKey}
								onChange={(e) => setVarKey(e.target.value)}
								placeholder="DATABASE_URL"
							/>
						</FormField>
						<FormField label={m.env_var_value_label()}>
							<Input
								required
								type={varIsSecret ? 'password' : 'text'}
								value={varValue}
								onChange={(e) => setVarValue(e.target.value)}
							/>
						</FormField>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={varIsSecret}
								onChange={(e) => setVarIsSecret(e.target.checked)}
							/>
							{m.env_var_encrypt_label()}
						</label>
						<Button type="submit" disabled={!current || saveVar.isPending}>
							{saveVar.isPending ? m.common_saving() : m.env_save_var()}
						</Button>
					</form>
				</Card>
			</div>

			<Card title={m.env_vars_table_title()}>
				<DataTable<PublicEnvironmentVariable>
					rows={current?.variables ?? []}
					empty={current ? m.env_vars_empty_scope() : m.env_vars_empty_profile()}
					columns={[
						{ key: 'key', label: m.env_col_key(), value: (row) => row.key },
						{
							key: 'visibility',
							label: m.env_col_visibility(),
							value: (row) => (row.isSecret ? m.env_vis_secret() : m.env_vis_plain()),
							render: (row) => (
								<Badge
									status={row.isSecret ? 'Protected' : 'Configured'}
									tone={row.isSecret ? 'info' : 'success'}
								/>
							),
						},
						{
							key: 'value',
							label: m.env_col_value_fp(),
							value: (row) =>
								row.isSecret
									? (row.fingerprint ?? m.env_encrypted())
									: (row.value ?? ''),
							render: (row) =>
								row.isSecret ? (
									<code className="text-xs text-muted-foreground">
										{m.env_secret_masked({
											fingerprint:
												row.fingerprint?.slice(0, 12) ?? m.env_sealed(),
										})}
									</code>
								) : (
									<code className="text-xs">{row.value}</code>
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
									disabled={removeVar.isPending}
									onClick={() => removeVar.mutate(row.id)}
								>
									{m.common_delete()}
								</Button>
							),
						},
					]}
				/>
			</Card>
		</>
	);
}
