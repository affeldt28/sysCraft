import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { HostingTools } from '@/components/hosting-tools';
import { MetricsChart } from '@/components/shared/charts';
import {
	Actions,
	Badge,
	Card,
	type Column,
	DataTable,
	DateText,
	Empty,
	Field,
	type FieldSpec,
	FieldsForm,
	Metric,
	NavLink,
	PageHeader,
	Tabs,
	Usage,
	useFeedback,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import {
	ArrowLeft,
	ArrowRight,
	Box,
	Check,
	Database,
	ExternalLink,
	Globe,
	LoaderCircle,
	Plus,
	Server,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useMock } from '@/lib/mock/context';
import type { MockService } from '@/lib/mock/service';
import { delay, isDomain, validateResource } from '@/lib/mock/service';
import { type Kind, labels, type Resource, type ResourceInput } from '@/lib/mock/types';
import { BackupsView } from './backups';
import { AccountsView } from './settings';

function phpFields(fields: FieldSpec[], values: Record<string, string>, service: MockService) {
	return fields.map((field) =>
		field.name === 'php'
			? {
					...field,
					options: [
						{ value: '', label: 'Select an installed PHP version' },
						...service.phpVersions(values.serverId ?? '').map((item) => ({
							value: item.version,
							label: `PHP ${item.version}${item.isDefault ? ' · Default' : ''}`,
						})),
					],
					hint: 'Only versions installed on the assigned server are available.',
				}
			: field,
	);
}
function useResourceFields(kind: Kind) {
	const { state } = useMock();
	const servers = state.resources
		.filter((r) => r.kind === 'servers')
		.map((r) => ({ value: r.id, label: r.name }));
	const websites = state.resources
		.filter((r) => r.kind === 'websites')
		.map((r) => ({ value: r.id, label: r.name }));
	const fields: FieldSpec[] = [
		{
			name: 'name',
			label: kind === 'servers' ? 'Display name' : `${labels[kind]} name`,
			required: true,
		},
		{
			name: 'serverId',
			label: 'Assigned server',
			options: [{ value: '', label: 'Select a server' }, ...servers],
			required: true,
		},
	];
	if (kind === 'websites')
		fields.push(
			{
				name: 'runtime',
				label: 'Website type',
				options: ['WordPress', 'PHP application', 'Static website', 'Docker application'],
			},
			{ name: 'php', label: 'PHP version', options: [] },
			{ name: 'image', label: 'Docker image (if applicable)' },
			{
				name: 'cpuLimit',
				label: 'CPU limit (cores)',
				type: 'number',
				min: 0.25,
				required: true,
			},
			{
				name: 'memoryLimit',
				label: 'Memory limit (MB)',
				type: 'number',
				min: 128,
				required: true,
			},
			{
				name: 'environment',
				label: 'Environment variables',
				type: 'textarea',
				hint: 'KEY=value, one per line. ',
			},
		);
	if (kind === 'containers')
		fields.push(
			{
				name: 'image',
				label: 'Container image',
				required: true,
				placeholder: 'nginx:alpine',
			},
			{
				name: 'ports',
				label: 'Port mappings',
				placeholder: '8080:80',
				hint: 'Comma-separated host:container pairs.',
			},
			{
				name: 'volumes',
				label: 'Volume mounts',
				type: 'textarea',
				hint: 'One source:/container/path mapping per line.',
			},
			{
				name: 'environment',
				label: 'Environment variables',
				type: 'textarea',
				hint: 'KEY=value, one per line.',
			},
			{
				name: 'network',
				label: 'Network',
				options: ['syscraft-web', 'syscraft-internal', 'bridge'],
			},
			{
				name: 'cpuLimit',
				label: 'CPU limit (cores)',
				type: 'number',
				min: 1,
				required: true,
			},
			{
				name: 'memoryLimit',
				label: 'Memory limit (MB)',
				type: 'number',
				min: 128,
				required: true,
			},
		);
	if (kind === 'servers')
		return [
			{ name: 'name', label: 'Display name', required: true },
			{ name: 'address', label: 'Hostname or IPv4 address', required: true },
			{
				name: 'connection',
				label: 'Connection configuration',
				options: ['Local agent', 'Remote agent'],
			},
			{
				name: 'labels',
				label: 'Labels',
				hint: 'Comma-separated labels. No SSH connections will be made.',
			},
		] satisfies FieldSpec[];

	if (kind === 'databases')
		return [
			fields[0]!,
			{
				name: 'databaseServerId',
				label: 'Central database server',
				required: true,
				options: [
					{ value: '', label: 'Choose a database server' },
					...state.databaseServers.map((host) => ({
						value: host.id,
						label: `${host.name} · ${host.engine} ${host.version}`,
					})),
				],
				hint: 'Create a logical database on an existing shared instance. No container is created.',
			},
			{
				name: 'applicationId',
				label: 'Assigned application',
				options: [{ value: '', label: 'No application' }, ...websites],
			},
			{
				name: 'maxConnections',
				label: 'Connection limit',
				type: 'number',
				min: 1,
				required: true,
			},
		];

	return fields;
}
export function ResourceList({ kind }: { kind: Kind }) {
	const { service } = useMock();
	const { confirm, run, busy } = useFeedback();
	const navigate = useNavigate();
	const [status, setStatus] = useState('All statuses');
	const resources = service.list(kind);
	const rows = resources.filter((r) => status === 'All statuses' || r.status === status);
	const columns: Column<Resource>[] = [
		{
			key: 'name',
			label: kind === 'servers' ? 'Hostname' : 'Name',
			value: (r) => r.name,
			render: (r) => (
				<NavLink href={`/${kind}/${r.id}`} className="flex items-center gap-3">
					<span className="flex size-[30px] items-center justify-center rounded-md border bg-card text-muted-foreground">
						{kind === 'websites' ? (
							<Globe size={15} />
						) : kind === 'containers' ? (
							<Box size={15} />
						) : kind === 'servers' ? (
							<Server size={15} />
						) : (
							<Database size={15} />
						)}
					</span>
					<span>
						{r.name}
						{kind === 'websites' && (
							<span className="block text-xs text-muted-foreground font-normal mt-1">
								{r.config.domain}
							</span>
						)}
					</span>
				</NavLink>
			),
		},
	];
	if (kind === 'websites')
		columns.push({
			key: 'runtime',
			label: 'Runtime',
			value: (r) => `${r.config.runtime} ${r.config.php ? `· PHP ${r.config.php}` : ''}`,
		});
	if (kind === 'containers')
		columns.push({
			key: 'image',
			label: 'Image',
			value: (r) => r.config.image ?? '',
			render: (r) => <code className="text-xs">{r.config.image}</code>,
		});
	if (kind === 'servers')
		columns.push(
			{ key: 'address', label: 'IP address', value: (r) => r.config.address ?? '' },
			{
				key: 'os',
				label: 'Operating system',
				value: (r) => r.config.os ?? 'Ubuntu 24.04 LTS',
			},
		);
	if (kind === 'databases')
		columns.push(
			{ key: 'engine', label: 'Engine', value: (r) => r.config.engine ?? '' },
			{ key: 'size', label: 'Size', value: (r) => r.config.size ?? '0 MB' },
		);
	columns.push({
		key: 'status',
		label: 'Status',
		value: (r) => r.status,
		render: (r) => <Badge status={r.status} />,
	});
	if (kind !== 'servers')
		columns.push({
			key: 'server',
			label: kind === 'databases' ? 'Database server' : 'Server',
			value: (r) =>
				kind === 'databases'
					? (service.databaseServer(r.config.databaseServerId ?? '')?.name ??
						'Unknown instance')
					: service.serverName(r.serverId),
			render: (r) => (
				<NavLink
					href={`/servers/${r.serverId}`}
					className="font-normal text-muted-foreground"
				>
					{kind === 'databases'
						? service.databaseServer(r.config.databaseServerId ?? '')?.name
						: service.serverName(r.serverId)}
				</NavLink>
			),
		});
	if (kind === 'websites' || kind === 'containers' || kind === 'servers')
		columns.push(
			{
				key: 'cpu',
				label: 'CPU',
				value: (r) => r.cpu,
				render: (r) => <Usage value={r.cpu} />,
			},
			{
				key: 'memory',
				label: 'Memory',
				value: (r) => r.memory,
				render: (r) => <Usage value={r.memory} />,
			},
		);
	if (kind === 'servers')
		columns.push(
			{
				key: 'disk',
				label: 'Disk',
				value: (r) => r.disk,
				render: (r) => <Usage value={r.disk} />,
			},
			{ key: 'agent', label: 'Agent', value: (r) => r.config.agent ?? '0.1.0' },
		);
	if (kind === 'containers')
		columns.push(
			{ key: 'ports', label: 'Ports', value: (r) => r.config.ports || '—' },
			{
				key: 'uptime',
				label: 'Uptime',
				value: (r) => (r.status === 'Running' ? '3d 12h' : '—'),
			},
		);
	if (kind === 'websites')
		columns.push({
			key: 'created',
			label: 'Created',
			value: (r) => r.created,
			render: (r) => <DateText value={r.created} />,
		});
	if (kind === 'databases')
		columns.push({
			key: 'application',
			label: 'Application',
			value: (r) => service.get(r.config.applicationId ?? '')?.name ?? 'Unassigned',
		});
	function remove(ids: string[]) {
		confirm({
			title: `Delete ${ids.length === 1 ? labels[kind].toLowerCase() : `${ids.length} resources`}?`,
			message:
				kind === 'websites'
					? 'This removes the website record and its associated resources.'
					: 'This removes the selected resource records.',
			label: 'Delete',
			action: () => service.remove(ids),
		});
	}
	return (
		<>
			<PageHeader
				title={
					kind === 'websites'
						? 'Websites & Domains'
						: kind[0]?.toUpperCase() + kind.slice(1)
				}
				description={`Manage your ${kind}.`}
			>
				<Button asChild>
					<NavLink href={`/${kind}/new`}>
						<Plus size={14} />
						{kind === 'servers' ? 'Add server' : `Create ${labels[kind].toLowerCase()}`}
					</NavLink>
				</Button>
			</PageHeader>
			<div className="grid grid-cols-2 lg:grid-cols-4 gap-5 mb-6">
				<Metric
					label={`Total ${kind}`}
					value={resources.length}
					detail="In this workspace"
				/>
				<Metric
					label={['servers', 'databases'].includes(kind) ? 'Connected' : 'Running'}
					value={
						resources.filter((r) => ['Connected', 'Running'].includes(r.status)).length
					}
					detail="Healthy resources"
				/>
				<Metric
					label={['servers', 'databases'].includes(kind) ? 'Unavailable' : 'Stopped'}
					value={
						resources.filter((r) => ['Unavailable', 'Stopped'].includes(r.status))
							.length
					}
					detail="Not currently active"
				/>
				<Metric label="Environment" value="Workspace" detail="Resource configuration" />
			</div>
			<DataTable
				rows={rows}
				columns={columns}
				searchLabel={`Search ${kind}…`}
				filter={
					<SearchableSelect
						aria-label="Filter by status"
						value={status}
						onChange={(e) => setStatus(e.target.value)}
					>
						{[
							'All statuses',
							...(['servers', 'databases'].includes(kind)
								? ['Connected', 'Unavailable']
								: ['Running', 'Stopped']),
						].map((s) => (
							<option key={s}>{s}</option>
						))}
					</SearchableSelect>
				}
				bulk={(ids) => (
					<Actions
						trigger="Bulk actions"
						items={[
							...(['servers', 'databases'].includes(kind)
								? []
								: [
										{
											label: 'Start selected',
											disabled: busy,
											onClick: () => {
												void run(() => service.lifecycle(ids, 'Start'));
											},
										},
										{
											label: 'Stop selected',
											disabled: busy,
											onClick: () => {
												void run(() => service.lifecycle(ids, 'Stop'));
											},
										},
									]),
							{ label: 'Delete selected', danger: true, onClick: () => remove(ids) },
						]}
					/>
				)}
				actions={(r) => [
					{
						label: 'View details',
						onClick: () => {
							void navigate({ to: `/${kind}/${r.id}` as '/' });
						},
					},
					{
						label: 'Edit settings',
						onClick: () => {
							void navigate({ to: `/${kind}/${r.id}/settings` as '/' });
						},
					},
					...(['servers', 'databases'].includes(kind)
						? []
						: [
								{
									label: r.status === 'Stopped' ? 'Start' : 'Stop',
									disabled: busy,
									onClick: () => {
										void run(() =>
											service.lifecycle(
												[r.id],
												r.status === 'Stopped' ? 'Start' : 'Stop',
											),
										);
									},
								},
								{
									label: 'Restart',
									disabled: busy,
									onClick: () => {
										void run(() => service.lifecycle([r.id], 'Restart'));
									},
								},
							]),
					{ label: 'Delete', danger: true, onClick: () => remove([r.id]) },
				]}
				empty={`No ${kind} match this search. Create a resource to get started.`}
			/>
		</>
	);
}
function defaults(kind: Kind, serverId: string): Record<string, string> {
	const common = { name: '', serverId };
	if (kind === 'websites')
		return {
			...common,
			domain: '',
			runtime: 'WordPress',
			php: '',
			image: '',
			cpuLimit: '2',
			memoryLimit: '1024',
			environment: 'APP_ENV=production',
		};
	if (kind === 'containers')
		return {
			...common,
			image: 'nginx:alpine',
			cpuLimit: '2',
			memoryLimit: '1024',
			environment: 'APP_ENV=production',
			ports: '8080:80',
			volumes: '',
			network: 'syscraft-web',
		};
	if (kind === 'servers')
		return { ...common, address: '', labels: '', connection: 'Local agent' };
	return {
		...common,
		databaseServerId: 'dbs-maria',
		engine: 'MariaDB',
		charset: 'utf8mb4',
		maxConnections: '100',
		applicationId: '',
	};
}
function databaseFormValues(values: Record<string, string>, service: MockService) {
	const host = service.databaseServer(values.databaseServerId ?? '');
	return host ? { ...values, serverId: host.serverId, engine: host.engine } : values;
}
function asInput(values: Record<string, string>): ResourceInput {
	const { name = '', serverId = '', ...config } = values;
	return { name, serverId, config };
}
export function ResourceCreate({ kind }: { kind: Kind }) {
	const { service } = useMock();
	const baseFields = useResourceFields(kind);
	const [values, setValues] = useState<Record<string, string>>(() => ({
		...defaults(kind, service.list('servers')[0]?.id ?? ''),
		...(kind === 'websites'
			? { php: service.defaultPhp(service.list('servers')[0]?.id ?? '') }
			: {}),
	}));
	const fields = phpFields(baseFields, values, service);
	const [step, setStep] = useState(0);
	const [error, setError] = useState('');
	const [progress, setProgress] = useState(0);
	const [created, setCreated] = useState<Resource | null>(null);
	const [testing, setTesting] = useState(false);
	const [connection, setConnection] = useState<'idle' | 'success' | 'failure'>('idle');
	const [testResult, setTestResult] = useState('Success');
	const wizard = kind === 'websites' || kind === 'servers';
	const steps =
		kind === 'websites'
			? [
					'Website type',
					'General configuration',
					'Domain configuration',
					'Runtime configuration',
					'Resource allocation',
					'Review and create',
				]
			: ['Server details', 'Connection test', 'Review and add'];
	const currentFields =
		kind === 'websites'
			? ([
					[],
					fields.filter((f) => ['name', 'serverId'].includes(f.name)),
					[
						{
							name: 'domain',
							label: 'Primary domain',
							required: true,
							placeholder: 'studio.example',
							hint: 'Enter the website domain.',
						},
					],
					fields.filter(
						(f) =>
							['php', 'image', 'environment'].includes(f.name) &&
							(values.runtime === 'Docker application'
								? f.name !== 'php'
								: values.runtime === 'Static website'
									? f.name === 'environment'
									: f.name !== 'image'),
					),
					fields.filter((f) => ['cpuLimit', 'memoryLimit'].includes(f.name)),
					[],
				][step] ?? [])
			: step === 0
				? fields
				: [];
	function next() {
		setError('');
		if (kind === 'websites') {
			if (step === 1 && (!values.name?.trim() || !values.serverId)) {
				setError('Enter a website name and select a server.');
				return;
			}
			if (step === 2 && !isDomain(values.domain ?? '')) {
				setError('Enter a valid domain, such as studio.example.');
				return;
			}
			if (step === 3) {
				const message = validateResource(kind, asInput(values));
				if (message) {
					setError(message);
					return;
				}
			}
			if (step === 4) {
				const message = validateResource(kind, asInput(values));
				if (message) {
					setError(message);
					return;
				}
			}
		} else {
			const message = validateResource(kind, asInput(values));
			if (message) {
				setError(message);
				return;
			}
		}
		setStep(step + 1);
	}
	async function create(input: ResourceInput, rethrow = false) {
		setError('');
		try {
			if (wizard) setProgress(20);
			await delay(350);
			if (wizard) setProgress(60);
			const resource = await service.create(kind, input);
			if (wizard) setProgress(100);
			setCreated(resource);
		} catch (error) {
			setProgress(0);
			setError(error instanceof Error ? error.message : 'Could not create resource.');
			if (rethrow) throw error;
		}
	}
	async function testConnection() {
		setTesting(true);
		setConnection('idle');
		await delay(900);
		setConnection(testResult === 'Success' ? 'success' : 'failure');
		setTesting(false);
	}
	if (created)
		return (
			<div className="max-w-2xl mx-auto">
				<Card>
					<div className="size-12 rounded-full bg-muted flex items-center justify-center mb-5 text-success">
						<Check size={24} />
					</div>
					<h1>
						{labels[kind]} {kind === 'servers' ? 'added' : 'created'}
					</h1>
					<p className="text-sm text-muted-foreground mt-3">
						{created.name} has been added to your workspace.
					</p>
					{kind === 'databases' && (
						<p className="text-sm text-muted-foreground mt-2">
							Created on{' '}
							{service.databaseServer(created.config.databaseServerId ?? '')?.name}.
							No container was created.
						</p>
					)}
					<div className="flex gap-3 mt-6">
						<Button asChild>
							<NavLink href={`/${kind}/${created.id}`}>
								View {labels[kind].toLowerCase()}
								<ArrowRight size={14} />
							</NavLink>
						</Button>
						<Button variant="outline" asChild>
							<NavLink href={`/${kind}`}>Back to list</NavLink>
						</Button>
					</div>
				</Card>
			</div>
		);
	return (
		<>
			<NavLink
				href={`/${kind}`}
				className="text-xs text-muted-foreground inline-flex items-center gap-2 mb-5"
			>
				<ArrowLeft size={13} />
				Back to {kind}
			</NavLink>
			<PageHeader
				title={`${kind === 'servers' ? 'Add' : 'Create'} ${labels[kind].toLowerCase()}`}
				description={
					kind === 'databases'
						? 'Create a database on an existing central database server. No new container or database instance is started.'
						: 'Configure your resource.'
				}
			/>
			<div className="max-w-3xl">
				<Card>
					{progress > 0 ? (
						<div role="status" className="py-10">
							<LoaderCircle className="animate-spin text-accent-text mb-4" />
							<h2>Preparing {kind === 'servers' ? 'connection' : 'deployment'}…</h2>
							<p className="text-sm text-muted-foreground mt-2">
								{progress < 60 ? 'Validating configuration' : 'Preparing resource'}
							</p>
							<div className="mt-1.5 h-[3px] overflow-hidden rounded-sm bg-muted [&>div]:h-full [&>div]:rounded-sm [&>div]:bg-chart-1 mt-5">
								<div style={{ width: `${progress}%` }} />
							</div>
						</div>
					) : wizard ? (
						<>
							<p className="text-xs text-muted-foreground mb-3">
								Step {step + 1} of {steps.length}
							</p>
							<div className="mb-7 flex gap-2">
								{steps.map((s, i) => (
									<span
										key={s}
										className={`h-[3px] flex-1 rounded-sm ${i <= step ? 'bg-chart-1' : 'bg-border'}`}
									/>
								))}
							</div>
							<h2 className="text-lg mb-6">{steps[step]}</h2>
							{kind === 'websites' && step === 0 ? (
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
									{[
										'WordPress',
										'PHP application',
										'Static website',
										'Docker application',
									].map((type, i) => (
										<button
											key={type}
											aria-pressed={values.runtime === type}
											data-state={
												values.runtime === type ? 'selected' : undefined
											}
											className={`flex flex-col items-start gap-3 rounded-md border bg-card p-5 text-left text-[13px] font-medium hover:border-input data-[state=selected]:border-chart-1 data-[state=selected]:bg-chart-1/5 data-[state=selected]:outline-1 data-[state=selected]:outline-chart-1`}
											onClick={() => setValues({ ...values, runtime: type })}
										>
											{
												[
													<Globe size={20} key="globe" />,
													<TerminalIcon key="terminal" />,
													<ExternalLink size={20} key="external" />,
													<Box size={20} key="box" />,
												][i]
											}
											<span>{type}</span>
											<span className="text-xs font-normal text-muted-foreground">
												{
													[
														'A content site with PHP and WordPress',
														'Your own PHP code and runtime',
														'HTML, CSS, and static assets',
														'Run an application from an image',
													][i]
												}
											</span>
										</button>
									))}
								</div>
							) : (
								<div className="grid gap-5 md:grid-cols-2">
									{currentFields.map((field) => (
										<Field
											key={field.name}
											{...field}
											value={values[field.name] ?? ''}
											onChange={(value) => {
												setValues({
													...values,
													[field.name]: value,
													...(field.name === 'serverId' &&
													kind === 'websites'
														? { php: service.defaultPhp(value) }
														: {}),
												});
												setConnection('idle');
											}}
										/>
									))}
								</div>
							)}
							{kind === 'servers' && step === 1 && (
								<div className="space-y-5">
									<p className="text-sm text-muted-foreground">
										Check the connection settings for {values.address}.
									</p>
									<Field
										name="outcome"
										label="Connection check"
										value={testResult}
										options={['Success', 'Failure']}
										onChange={(v) => {
											setTestResult(v);
											setConnection('idle');
										}}
									/>
									<Button
										variant="outline"
										onClick={testConnection}
										disabled={testing}
									>
										{testing ? (
											<LoaderCircle size={14} className="animate-spin" />
										) : (
											<Server size={14} />
										)}
										Test connection
									</Button>
									{connection === 'success' && (
										<p role="status" className="text-sm text-success">
											Connection check completed. You can continue.
										</p>
									)}
									{connection === 'failure' && (
										<FieldError>
											Connection check failed. Choose Success to retry or go
											back to change the address.
										</FieldError>
									)}
								</div>
							)}
							{step === steps.length - 1 && (
								<dl className="grid grid-cols-2 gap-[18px] md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
									{Object.entries(values)
										.filter(
											([key, value]) =>
												value &&
												[
													'name',
													'domain',
													'runtime',
													'php',
													'cpuLimit',
													'memoryLimit',
													'address',
													'connection',
													'engine',
												].includes(key),
										)
										.map(([key, value]) => (
											<div key={key}>
												<dt className="capitalize">
													{key.replace(/([A-Z])/g, ' $1')}
												</dt>
												<dd>{value}</dd>
											</div>
										))}
									<div>
										<dt>Assigned server</dt>
										<dd>
											{kind === 'servers'
												? 'This server'
												: service.serverName(values.serverId ?? '')}
										</dd>
									</div>
								</dl>
							)}
							{error && <FieldError className="mt-5">{error}</FieldError>}
							{kind === 'websites' && step === 3 && (
								<NavLink href="/php" className="text-xs underline block mt-4">
									Manage PHP versions
								</NavLink>
							)}

							<div className="flex justify-between border-t pt-5 mt-5">
								<Button
									variant="outline"
									onClick={() => setStep(step - 1)}
									disabled={step === 0}
								>
									Back
								</Button>
								{step === steps.length - 1 ? (
									<Button
										onClick={() =>
											create(
												asInput({
													...values,
													...(['servers', 'databases'].includes(kind)
														? {
																os: 'Ubuntu 24.04 LTS',
																agent: '0.1.0',
																cores: '4 vCPU',
																ram: '8 GB',
																storage: '80 GB SSD',
															}
														: {}),
												}),
											)
										}
									>
										{kind === 'servers' ? 'Add server' : 'Create website'}
										<ArrowRight size={14} />
									</Button>
								) : (
									<Button
										onClick={next}
										disabled={
											testing ||
											(kind === 'servers' &&
												step === 1 &&
												connection !== 'success')
										}
									>
										Next
										<ArrowRight size={14} />
									</Button>
								)}
							</div>
						</>
					) : (
						<FieldsForm
							fields={fields}
							normalizeValues={
								kind === 'databases'
									? (values) => databaseFormValues(values, service)
									: undefined
							}
							initial={values}
							submit={`Create ${labels[kind].toLowerCase()}`}
							onSave={async (input) => {
								input =
									kind === 'databases'
										? databaseFormValues(input, service)
										: input;
								const issue = validateResource(kind, asInput(input));
								if (issue) throw new Error(issue);
								await create(
									asInput({
										...input,
										...(kind === 'databases'
											? {
													version:
														input.engine === 'MariaDB' ? '11.8' : '17',
													size: '0 MB',
													port:
														input.engine === 'MariaDB'
															? '3306'
															: '5432',
												}
											: {}),
									}),
									true,
								);
							}}
						></FieldsForm>
					)}
					{!wizard && error && <FieldError className="mt-4">{error}</FieldError>}
				</Card>
			</div>
		</>
	);
}
function TerminalIcon() {
	return <span className="font-mono text-lg">&gt;_</span>;
}
export function ResourceDetail({
	kind,
	id,
	tab = 'overview',
}: {
	kind: Kind;
	id: string;
	tab?: string;
}) {
	const { state, service } = useMock();
	const { confirm, run, busy } = useFeedback();
	const navigate = useNavigate();
	const fields = useResourceFields(kind);
	const resource = service.get(id);
	const base = `/${kind}/${id}`;
	if (!resource || resource.kind !== kind)
		return (
			<Empty
				title={`${labels[kind]} not found`}
				description="This resource may have been deleted, or the link is invalid."
			>
				<Button asChild>
					<NavLink href={`/${kind}`}>Back to {kind}</NavLink>
				</Button>
			</Empty>
		);
	const pages: Record<Kind, string[]> = {
		websites: ['overview', 'settings', 'domains', 'backups', 'logs'],
		containers: ['overview', 'logs', 'settings'],
		servers: ['overview', 'metrics', 'services', 'settings'],
		databases: ['overview', 'users', 'backups', 'settings'],
	};
	const current = tab === 'overview' ? base : `${base}/${tab}`;
	return (
		<>
			<PageHeader
				title={resource.name}
				description={
					resource.config.domain ??
					resource.config.address ??
					resource.config.image ??
					resource.config.engine
				}
			>
				<Badge status={resource.status} />
				{kind !== 'servers' && (
					<Actions
						trigger="Manage"
						items={[
							...(kind === 'databases'
								? []
								: [
										{
											label: resource.status === 'Stopped' ? 'Start' : 'Stop',
											disabled: busy,
											onClick: () => {
												void run(() =>
													service.lifecycle(
														[id],
														resource.status === 'Stopped'
															? 'Start'
															: 'Stop',
													),
												);
											},
										},
										{
											label: 'Restart',
											disabled: busy,
											onClick: () => {
												void run(() => service.lifecycle([id], 'Restart'));
											},
										},
									]),
							{
								label: 'Delete',
								danger: true,
								onClick: () =>
									confirm({
										title: `Delete ${resource.name}?`,
										message:
											'This removes the resource record and its associated resources.',
										label: 'Delete',
										action: async () => {
											await service.remove([id]);
											await navigate({ to: `/${kind}` as '/' });
										},
									}),
							},
						]}
					/>
				)}
			</PageHeader>
			<Tabs
				items={pages[kind].map((page) => ({
					label: page[0]?.toUpperCase() + page.slice(1),
					href: page === 'overview' ? base : `${base}/${page}`,
				}))}
				active={current}
			/>
			{kind === 'websites' && tab === 'overview' && <HostingTools id={id} />}
			{tab === 'settings' ? (
				<div className="max-w-3xl">
					<Card>
						<FieldsForm
							key={id}
							title={`${labels[kind]} settings`}
							fields={
								kind === 'websites'
									? (values) => phpFields(fields, values, service)
									: kind === 'databases'
										? fields.map((field) =>
												field.name === 'databaseServerId'
													? {
															...field,
															disabled: true,
															hint: 'Moving a database requires a migration (unavailable).',
														}
													: field,
											)
										: fields
							}
							normalizeValues={
								kind === 'websites'
									? (values, field) =>
											field === 'serverId'
												? {
														...values,
														php: service.defaultPhp(
															values.serverId ?? '',
														),
													}
												: values
									: undefined
							}
							initial={{
								...resource.config,
								name: resource.name,
								serverId: resource.serverId,
							}}
							onSave={(input) => service.update(id, asInput(input))}
						/>
						{kind === 'websites' && (
							<NavLink href="/php" className="text-xs underline block mt-4">
								Manage PHP versions
							</NavLink>
						)}
					</Card>
				</div>
			) : tab === 'domains' ? (
				<DomainsView resource={resource} />
			) : tab === 'backups' ? (
				<BackupsView sourceId={id} />
			) : tab === 'logs' ? (
				<LogViewer resource={resource} />
			) : tab === 'users' ? (
				<AccountsView databaseId={id} />
			) : tab === 'services' ? (
				<ServicesView resource={resource} />
			) : tab === 'metrics' ? (
				<div className="grid lg:grid-cols-2 gap-5">
					<MetricsChart title="CPU, memory & storage" offset={resource.cpu / 4} />
					<MetricsChart title="Network traffic" mode="network" />
				</div>
			) : kind === 'databases' ? (
				<DatabaseOverview resource={resource} />
			) : (
				<>
					<div className="grid grid-cols-2 lg:grid-cols-4 gap-5 mb-6">
						<Metric
							label="CPU utilization"
							value={`${resource.cpu}%`}
							detail={
								resource.config.cores ??
								`${resource.config.cpuLimit ?? '2'} cores allocated`
							}
						/>
						<Metric
							label="Memory utilization"
							value={`${resource.memory}%`}
							detail={
								resource.config.ram ??
								`${resource.config.memoryLimit ?? '1024'} MB allocated`
							}
						/>
						<Metric
							label="Disk utilization"
							value={`${resource.disk}%`}
							detail={resource.config.size ?? resource.config.storage ?? 'Storage'}
						/>
						<Metric
							label="Uptime"
							value={
								['Running', 'Connected'].includes(resource.status) ? '3d 12h' : '—'
							}
							detail="Recorded uptime"
						/>
					</div>
					<div className="grid items-start gap-5 min-[68.8125rem]:grid-cols-[2fr_1fr]">
						<div className="space-y-5">
							<MetricsChart
								title={
									kind === 'containers'
										? 'Container resource usage'
										: 'Resource utilization'
								}
								offset={resource.cpu / 5}
							/>
							{kind === 'servers' && (
								<MetricsChart title="Network traffic" mode="network" />
							)}
							<Card title="Recent events">
								<Timeline resourceId={id} />
							</Card>
						</div>
						<div className="space-y-5">
							<Card title={`${labels[kind]} information`}>
								<dl className="grid grid-cols-2 gap-[18px] md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
									<div>
										<dt>Status</dt>
										<dd>
											<Badge status={resource.status} />
										</dd>
									</div>
									<div>
										<dt>Created</dt>
										<dd>
											<DateText value={resource.created} />
										</dd>
									</div>
									{kind !== 'servers' && (
										<div>
											<dt>Assigned server</dt>
											<dd>
												<NavLink href={`/servers/${resource.serverId}`}>
													{service.serverName(resource.serverId)}
												</NavLink>
											</dd>
										</div>
									)}
									{Object.entries(resource.config)
										.filter(
											([key]) =>
												![
													'environment',
													'token',
													'applicationId',
													'containerId',
												].includes(key),
										)
										.map(([key, value]) => (
											<div key={key}>
												<dt className="capitalize">
													{key.replace(/([A-Z])/g, ' $1')}
												</dt>
												<dd>{value || '—'}</dd>
											</div>
										))}
									{resource.config.containerId &&
										service.get(resource.config.containerId) && (
											<div>
												<dt>Associated container</dt>
												<dd>
													<NavLink
														href={`/containers/${resource.config.containerId}`}
													>
														{
															service.get(resource.config.containerId)
																?.name
														}
													</NavLink>
												</dd>
											</div>
										)}
									{resource.config.applicationId &&
										service.get(resource.config.applicationId) && (
											<div>
												<dt>Application</dt>
												<dd>
													<NavLink
														href={`/websites/${resource.config.applicationId}`}
													>
														{
															service.get(
																resource.config.applicationId,
															)?.name
														}
													</NavLink>
												</dd>
											</div>
										)}
								</dl>
							</Card>
							{kind === 'servers' && (
								<Card title="Assigned resources">
									<div className="space-y-3">
										{state.resources
											.filter((r) => r.serverId === id)
											.map((r) => (
												<NavLink
													key={r.id}
													href={`/${r.kind}/${r.id}`}
													className="flex justify-between text-xs"
												>
													<span>{r.name}</span>
													<Badge status={r.status} />
												</NavLink>
											))}
										{!state.resources.some((r) => r.serverId === id) && (
											<p className="text-xs text-muted-foreground">
												No resources assigned.
											</p>
										)}
									</div>
								</Card>
							)}
							{resource.config.environment && (
								<Card title="Environment variables">
									<pre className="max-h-[420px] overflow-auto rounded-md bg-log-background p-[18px] font-mono text-[13px] leading-relaxed text-log-foreground">
										{resource.config.environment}
									</pre>
								</Card>
							)}
						</div>
					</div>
				</>
			)}
		</>
	);
}
export function Timeline({ resourceId }: { resourceId?: string }) {
	const { state } = useMock();
	const events = state.activity
		.filter((event) => !resourceId || event.resourceId === resourceId)
		.slice(0, 5);
	return (
		<>
			{events.length === 0 ? (
				<Empty title="No recent events" description="Resource activity will appear here." />
			) : (
				events.map((event) => (
					<div
						className="relative flex gap-3 border-b py-[13px] last:border-0"
						key={event.id}
					>
						<span className="flex size-[25px] shrink-0 items-center justify-center rounded-full border text-muted-foreground">
							<Check size={12} />
						</span>
						<div className="flex-1 min-w-0">
							<p className="text-xs font-medium">
								{event.type}{' '}
								<span className="font-normal text-muted-foreground">
									· {event.resource}
								</span>
							</p>
							<p className="text-xs text-muted-foreground mt-1">{event.details}</p>
						</div>
						<span className="text-xs text-muted-foreground whitespace-nowrap">
							<DateText value={event.timestamp} />
						</span>
					</div>
				))
			)}
		</>
	);
}
function DomainsView({ resource }: { resource: Resource }) {
	const { state, service } = useMock();
	const { confirm, run } = useFeedback();
	const [editing, setEditing] = useState<string | null>(null);
	const [domain, setDomain] = useState('');
	return (
		<Card title="Domains" description="Manage website domains and aliases.">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void run(() => {
						service.domain(resource.id, domain, editing ?? undefined);
						setDomain('');
						setEditing(null);
					}, 'Domain saved.');
				}}
				className="flex items-end flex-wrap gap-3 mb-6"
			>
				<Field
					name="domain"
					label={editing ? 'Edit domain' : 'Add domain'}
					value={domain}
					onChange={setDomain}
					required
					placeholder="shop.example"
				/>
				<Button type="submit">{editing ? 'Save domain' : 'Add domain'}</Button>
				{editing && (
					<Button
						variant="outline"
						type="button"
						onClick={() => {
							setEditing(null);
							setDomain('');
						}}
					>
						Cancel
					</Button>
				)}
			</form>
			<DataTable
				rows={state.domains.filter((d) => d.websiteId === resource.id)}
				columns={[
					{ key: 'hostname', label: 'Hostname', value: (d) => d.hostname },
					{
						key: 'primary',
						label: 'Type',
						value: (d) => (d.primary ? 'Primary' : 'Alias'),
						render: (d) => <Badge status={d.primary ? 'Primary' : 'Alias'} />,
					},
				]}
				actions={(d) => [
					{
						label: 'Edit',
						onClick: () => {
							setEditing(d.id);
							setDomain(d.hostname);
						},
					},
					{
						label: 'Set as primary',
						disabled: d.primary,
						onClick: () => {
							service.primaryDomain(d.id);
						},
					},
					{
						label: 'Remove',
						disabled: d.primary,
						danger: true,
						onClick: () =>
							confirm({
								title: 'Remove domain?',
								message:
									'This removes the alias. The primary domain cannot be removed until another domain is selected.',
								action: () => service.removeDomain(d.id),
							}),
					},
				]}
			/>
		</Card>
	);
}
export function LogViewer({ resource }: { resource: Resource }) {
	const [query, setQuery] = useState('');
	const [level, setLevel] = useState('All levels');
	const logs = Array.from({ length: 24 }, (_, i) => ({
		id: i,
		time: `09:${String(20 + i).padStart(2, '0')}:00`,
		level: i % 9 === 0 ? 'ERROR' : i % 5 === 0 ? 'WARN' : 'INFO',
		message:
			i % 9 === 0
				? 'Upstream connection retried'
				: i % 5 === 0
					? 'Request exceeded latency threshold'
					: `Request handled by ${resource.name} · status=200 duration=${12 + i}ms`,
	}));
	const filtered = logs.filter(
		(log) =>
			(level === 'All levels' || log.level === level) &&
			`${log.message} ${log.time}`.toLowerCase().includes(query.toLowerCase()),
	);
	return (
		<Card
			title="Application logs"
			description="Review application logs and filter recent entries."
		>
			<div className="flex gap-3 flex-wrap mb-4">
				<Input
					aria-label="Search logs"
					placeholder="Search logs…"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				<SearchableSelect
					aria-label="Filter log level"
					value={level}
					onChange={(e) => setLevel(e.target.value)}
				>
					{['All levels', 'INFO', 'WARN', 'ERROR'].map((l) => (
						<option key={l}>{l}</option>
					))}
				</SearchableSelect>
				<Button
					variant="outline"
					onClick={() => {
						const blob = new Blob(
							[
								filtered
									.map((log) => `${log.time} ${log.level} ${log.message}`)
									.join('\n'),
							],
							{ type: 'text/plain' },
						);
						const url = URL.createObjectURL(blob);
						const link = document.createElement('a');
						link.href = url;
						link.download = `${resource.name}-logs.txt`;
						link.click();
						URL.revokeObjectURL(url);
					}}
				>
					Download logs
				</Button>
			</div>
			<p className="text-xs text-muted-foreground mb-3" role="status">
				Deterministic sample logs · not a live stream
			</p>
			<div className="max-h-[420px] overflow-auto rounded-md bg-log-background p-[18px] font-mono text-[13px] leading-relaxed text-log-foreground">
				{filtered.map((log) => (
					<div key={log.id}>
						<span className="opacity-50">{log.time} </span>
						<span
							className={
								log.level === 'ERROR'
									? 'text-red-300'
									: log.level === 'WARN'
										? 'text-amber-200'
										: 'text-emerald-300'
							}
						>
							{log.level.padEnd(5, ' ')}{' '}
						</span>
						{log.message}
					</div>
				))}
				{filtered.length === 0 && <p>No log lines match your search.</p>}
			</div>
		</Card>
	);
}
function ServicesView({ resource }: { resource: Resource }) {
	const { state, service } = useMock();
	const { run, busy } = useFeedback();
	const entries = Object.entries(state.services[resource.id] ?? {}).map(([name, running]) => ({
		id: name,
		name,
		running,
	}));
	return (
		<Card title="System services" description="Review system service states.">
			<DataTable
				rows={entries}
				columns={[
					{
						key: 'name',
						label: 'Service',
						value: (r) => r.name,
						render: (r) => (r.name === 'SysCraft agent' ? 'SysCraft agent' : r.name),
					},
					{
						key: 'status',
						label: 'Status',
						value: (r) => (r.running ? 'Running' : 'Stopped'),
						render: (r) => <Badge status={r.running ? 'Running' : 'Stopped'} />,
					},
				]}
				actions={(r) => [
					{
						label: r.running ? 'Stop service' : 'Start service',
						disabled: busy,
						onClick: () => {
							void run(() => service.service(resource.id, r.name));
						},
					},
				]}
			/>
		</Card>
	);
}

function DatabaseOverview({ resource }: { resource: Resource }) {
	const { service } = useMock();
	const host = service.databaseServer(resource.config.databaseServerId ?? '');
	return (
		<>
			<div className="grid grid-cols-2 lg:grid-cols-4 gap-5 mb-6">
				<Metric
					label="Database engine"
					value={host?.engine ?? 'Unknown'}
					detail={`Shared instance · v${host?.version ?? '—'}`}
				/>
				<Metric
					label="Database size"
					value={resource.config.size ?? '0 MB'}
					detail="Logical database storage"
				/>
				<Metric
					label="Connection"
					value={resource.status}
					detail="No dedicated container"
				/>
				<Metric
					label="Central database server"
					value={host?.name ?? 'Unknown'}
					detail={service.serverName(resource.serverId)}
				/>
			</div>
			<div className="grid items-start gap-5 min-[68.8125rem]:grid-cols-[2fr_1fr]">
				<Card title="Database connection">
					<dl className="grid grid-cols-2 gap-[18px] md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
						<div>
							<dt>Database</dt>
							<dd>{resource.name}</dd>
						</div>
						<div>
							<dt>Central instance</dt>
							<dd>{host?.name}</dd>
						</div>
						<div>
							<dt>Hostname</dt>
							<dd>{host?.hostname}</dd>
						</div>
						<div>
							<dt>Port</dt>
							<dd>{host?.port}</dd>
						</div>
						<div>
							<dt>Host server</dt>
							<dd>
								<NavLink href={`/servers/${resource.serverId}`}>
									{service.serverName(resource.serverId)}
								</NavLink>
							</dd>
						</div>
						<div>
							<dt>Created</dt>
							<dd>
								<DateText value={resource.created} />
							</dd>
						</div>
					</dl>
				</Card>
				<Card title="Recent events">
					<Timeline resourceId={resource.id} />
				</Card>
			</div>
		</>
	);
}
