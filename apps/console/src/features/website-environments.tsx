import type {
	EnvironmentAccessMode,
	EnvironmentType,
	PublicEnvironmentVariable,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Card, DataTable, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	applyWebsiteEnvironment,
	deleteEnvironmentVariable,
	getWebsiteEnvironments,
	upsertEnvironmentVariable,
	upsertWebsiteEnvironment,
} from '@/lib/environments.functions';
import { unwrap } from '@/lib/providers';
import { getWebsite } from '@/lib/websites.functions';

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}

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
			if (!current) throw new Error('Save environment configuration first.');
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
			if (!current) throw new Error('Select a configured environment.');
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
	const tabNames = isGit
		? [
				'overview',
				'domains',
				'deployments',
				'environments',
				'files',
				'settings',
				'logs',
				'activity',
			]
		: [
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
			];

	return (
		<>
			<PageHeader
				title={site ? `${site.name} · Environments` : 'Environments'}
				description={
					site
						? `${site.primaryDomain} · Application environment configuration & encrypted variables`
						: undefined
				}
			>
				{current && (
					<Button
						type="button"
						disabled={applyRuntime.isPending}
						onClick={() => applyRuntime.mutate()}
					>
						{applyRuntime.isPending
							? 'Applying…'
							: current.pendingRestart
								? 'Apply & restart runtime'
								: 'Re-apply configuration'}
					</Button>
				)}
			</PageHeader>
			<Tabs
				active={`/websites/${id}/environments`}
				items={tabNames.map((v) => ({
					label: v === 'wordpress' ? 'WordPress' : v[0]!.toUpperCase() + v.slice(1),
					href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
				}))}
			/>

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
					Saved changes to <strong>{current.label}</strong> require applying and
					restarting the runtime container to take effect.
				</div>
			)}

			<div className="mb-5 grid gap-5 lg:grid-cols-2">
				<Card title="Environment profile">
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveEnv.mutate();
						}}
					>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Environment scope">
								<SearchableSelect
									value={selectedName}
									onChange={(e) =>
										setSelectedName(e.target.value as EnvironmentType)
									}
								>
									<option value="production">Production</option>
									<option value="staging">Staging</option>
									<option value="development">Development</option>
								</SearchableSelect>
							</Field>
							<Field label="Display label">
								<Input
									required
									value={label}
									onChange={(e) => setLabel(e.target.value)}
								/>
							</Field>
						</div>
						<Field label="Associated domains (comma-separated)">
							<Input
								value={domainsText}
								onChange={(e) => setDomainsText(e.target.value)}
								placeholder="app.example.com"
							/>
						</Field>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="CPU cores limit">
								<Input
									type="number"
									step="0.1"
									min={0.1}
									max={16}
									value={cpuCores}
									onChange={(e) => setCpuCores(e.target.value)}
								/>
							</Field>
							<Field label="Memory limit (MiB)">
								<Input
									type="number"
									min={256}
									max={16384}
									value={memoryMib}
									onChange={(e) => setMemoryMib(e.target.value)}
								/>
							</Field>
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Access restriction">
								<SearchableSelect
									value={accessMode}
									onChange={(e) =>
										setAccessMode(e.target.value as EnvironmentAccessMode)
									}
								>
									<option value="public">Public</option>
									<option value="basic_auth">HTTP Basic auth</option>
									<option value="ip_allowlist">IP allowlist</option>
									<option value="basic_auth_and_ip">
										Basic auth & IP allowlist
									</option>
								</SearchableSelect>
							</Field>
							<Field label="Allowed CIDRs">
								<Input
									value={allowedCidrsText}
									onChange={(e) => setAllowedCidrsText(e.target.value)}
									placeholder="203.0.113.0/24"
								/>
							</Field>
						</div>
						{isGit && (
							<Field label="Tracked deployment branch">
								<Input
									value={autoDeployBranch}
									onChange={(e) => setAutoDeployBranch(e.target.value)}
									placeholder="main"
								/>
							</Field>
						)}
						<Button type="submit" disabled={saveEnv.isPending}>
							{saveEnv.isPending ? 'Saving…' : 'Save environment settings'}
						</Button>
					</form>
				</Card>

				<Card title="Add environment variable">
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							saveVar.mutate();
						}}
					>
						<Field label="Key (uppercase identifier)">
							<Input
								required
								value={varKey}
								onChange={(e) => setVarKey(e.target.value)}
								placeholder="DATABASE_URL"
							/>
						</Field>
						<Field label="Value">
							<Input
								required
								type={varIsSecret ? 'password' : 'text'}
								value={varValue}
								onChange={(e) => setVarValue(e.target.value)}
							/>
						</Field>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={varIsSecret}
								onChange={(e) => setVarIsSecret(e.target.checked)}
							/>
							Encrypt as secret (never returned in API responses or logs)
						</label>
						<Button type="submit" disabled={!current || saveVar.isPending}>
							{saveVar.isPending ? 'Saving…' : 'Save variable'}
						</Button>
					</form>
				</Card>
			</div>

			<Card title="Configured environment variables">
				<DataTable<PublicEnvironmentVariable>
					rows={current?.variables ?? []}
					empty={
						current
							? 'No environment variables defined for this scope.'
							: 'Save the environment profile above to add variables.'
					}
					columns={[
						{ key: 'key', label: 'Key', value: (row) => row.key },
						{
							key: 'visibility',
							label: 'Visibility',
							value: (row) => (row.isSecret ? 'Secret' : 'Plain'),
							render: (row) => (
								<Badge status={row.isSecret ? 'Protected' : 'Configured'} />
							),
						},
						{
							key: 'value',
							label: 'Value / Fingerprint',
							value: (row) =>
								row.isSecret ? (row.fingerprint ?? 'Encrypted') : (row.value ?? ''),
							render: (row) =>
								row.isSecret ? (
									<code className="text-xs text-muted-foreground">
										[Secret · {row.fingerprint?.slice(0, 12) ?? 'sealed'}]
									</code>
								) : (
									<code className="text-xs">{row.value}</code>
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
									disabled={removeVar.isPending}
									onClick={() => removeVar.mutate(row.id)}
								>
									Delete
								</Button>
							),
						},
					]}
				/>
			</Card>
		</>
	);
}
