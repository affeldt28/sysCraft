import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Card, DataTable, useFeedback } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	cancelPackageJob,
	getHostPackages,
	getPackageJobs,
	queuePackageJobs,
} from '@/lib/host-packages.functions';
import { unwrap } from '@/lib/providers';

const jobsKey = ['host-package-jobs'];
const actionLabels = {
	upgrade: 'Update all packages',
	security: 'Apply security patches',
	upgrade_package: 'Update a package',
	install: 'Install package',
	remove: 'Remove package',
} as const;
type Action = keyof typeof actionLabels;

export function HostPackages() {
	const [open, setOpen] = useState(false);
	return (
		<Card title="Server updates and packages">
			<Button
				variant="outline"
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{open ? 'Hide package management' : 'Manage packages'}
			</Button>
			{open && <PackageManagement />}
		</Card>
	);
}

function PackageManagement() {
	const cache = useQueryClient();
	const { busy, confirm } = useFeedback();
	const [target, setTarget] = useState('');
	const [showUpdates, setShowUpdates] = useState(false);
	const [action, setAction] = useState<Action>('security');
	const [packageName, setPackageName] = useState('');
	const [scheduled, setScheduled] = useState(false);
	const [start, setStart] = useState('');
	const [end, setEnd] = useState('');
	const query = useQuery({
		queryKey: jobsKey,
		queryFn: async () => unwrap(await getPackageJobs()),
		refetchInterval: 5000,
	});
	const inventory = useQuery({
		queryKey: ['host-packages', target],
		queryFn: async () => unwrap(await getHostPackages({ data: target })),
		enabled: Boolean(target),
		retry: false,
	});
	const packageChange =
		action === 'install' || action === 'remove' || action === 'upgrade_package';
	const targetName = query.data?.hosts.find(({ id }) => id === target)?.name;
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const startTime = new Date(start);
	const endTime = new Date(end);
	const validWindow =
		startTime.getTime() > Date.now() &&
		endTime.getTime() > startTime.getTime() &&
		endTime.getTime() - startTime.getTime() <= 24 * 60 * 60 * 1000;
	function submit(event: FormEvent) {
		event.preventDefault();
		if (scheduled && !validWindow) return;
		confirm({
			title: `${actionLabels[action]} on ${targetName ?? 'all servers'}?`,
			message: `${scheduled ? `Start between ${startTime.toLocaleString()} and ${endTime.toLocaleString()} (${zone}).` : 'Queue for the next available slot.'} Package changes can restart services and interrupt sites. Removal can also remove dependent packages.`,
			label: 'Queue package operation',
			action: async () => {
				unwrap(
					await queuePackageJobs({
						data: {
							action,
							serverId: target || undefined,
							package: packageChange ? packageName.trim() : undefined,
							window: scheduled
								? { start: startTime.toISOString(), end: endTime.toISOString() }
								: undefined,
						},
					}),
				);
				await cache.invalidateQueries({ queryKey: jobsKey });
			},
		});
	}

	return (
		<div className="mt-4 space-y-5">
			<form className="space-y-4" onSubmit={submit}>
				<div className="grid gap-3 sm:grid-cols-2">
					<label className="grid gap-1.5 text-sm">
						<span>Target server</span>
						<SearchableSelect
							aria-label="Target server"
							value={target}
							onChange={(event) => setTarget(event.target.value)}
						>
							<option value="">All servers</option>
							{query.data?.hosts.map((host) => (
								<option key={host.id} value={host.id}>
									{host.name}
								</option>
							))}
						</SearchableSelect>
					</label>
					<label className="grid gap-1.5 text-sm">
						<span>Package operation</span>
						<SearchableSelect
							aria-label="Package operation"
							value={action}
							onChange={(event) => setAction(event.target.value as Action)}
						>
							{Object.entries(actionLabels).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</SearchableSelect>
					</label>
				</div>
				{packageChange && (
					<label className="grid gap-1.5 text-sm">
						<span>Exact package name</span>
						<Input
							required
							value={packageName}
							maxLength={128}
							onChange={(event) => setPackageName(event.target.value)}
						/>
					</label>
				)}
				<label className="flex items-center gap-2 text-sm">
					<Input
						type="checkbox"
						checked={scheduled}
						onChange={(event) => setScheduled(event.target.checked)}
					/>
					Schedule a maintenance window
				</label>
				{scheduled && (
					<div className="space-y-2">
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="grid gap-1.5 text-sm">
								<span>Earliest start</span>
								<Input
									type="datetime-local"
									value={start}
									onChange={(event) => setStart(event.target.value)}
									required
								/>
							</label>
							<label className="grid gap-1.5 text-sm">
								<span>Latest start</span>
								<Input
									type="datetime-local"
									value={end}
									onChange={(event) => setEnd(event.target.value)}
									required
								/>
							</label>
						</div>
						<p className="text-sm text-muted-foreground">
							Times use {zone}. Choose a window of up to 24 hours. Updates run one
							server at a time and may finish after the window.
						</p>
					</div>
				)}
				<Button
					type="submit"
					disabled={
						busy ||
						!query.data?.hosts.length ||
						(packageChange && (!target || !packageName.trim())) ||
						(scheduled && !validWindow) ||
						(action === 'security' && inventory.data?.security === false)
					}
				>
					{scheduled ? 'Schedule operation' : 'Review operation'}
				</Button>
				{query.error && <FieldError>{query.error.message}</FieldError>}
			</form>

			{target && (
				<section className="space-y-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h3 className="font-semibold">
							{showUpdates ? 'Available updates' : 'Installed packages'}
						</h3>
						<Button
							variant="outline"
							type="button"
							aria-pressed={showUpdates}
							onClick={() => setShowUpdates(!showUpdates)}
						>
							{showUpdates ? 'Show installed packages' : 'Show available updates'}
						</Button>
						<Button
							variant="outline"
							type="button"
							disabled={inventory.isFetching}
							onClick={() => void inventory.refetch()}
						>
							Refresh inventory
						</Button>
					</div>
					{inventory.isFetching && <p role="status">Reading package inventory…</p>}
					{inventory.error && <FieldError>{inventory.error.message}</FieldError>}
					{inventory.data && (
						<>
							<p className="text-sm text-muted-foreground">
								{showUpdates ? 'From the server’s cached package metadata · ' : ''}
								Package manager {inventory.data.manager.toUpperCase()}
								{inventory.data.rebootRequired ? ' · Reboot required' : ''}
								{inventory.data.security
									? ''
									: ' · Security-only updates require unattended-upgrades'}
								{inventory.data.truncated
									? ' · Showing the first 2,000 packages'
									: ''}
							</p>
							<DataTable
								rows={(showUpdates
									? (inventory.data.updates ?? [])
									: inventory.data.packages
								).map((row) => ({
									...row,
									id: `${row.name}:${row.version}`,
								}))}
								searchLabel={
									showUpdates
										? 'Search available updates'
										: 'Search installed packages'
								}
								empty={
									showUpdates
										? inventory.data.updates
											? 'No updates in the package cache.'
											: 'Update information is unavailable in the package cache.'
										: 'No installed packages.'
								}
								columns={[
									{ key: 'name', label: 'Package', value: (row) => row.name },
									{
										key: 'version',
										label: showUpdates
											? 'Available version'
											: 'Installed version',
										value: (row) => row.version,
									},
								]}
							/>
						</>
					)}
				</section>
			)}

			<section className="space-y-3">
				<h3 className="font-semibold">Package jobs</h3>
				<DataTable
					rows={query.data?.jobs ?? []}
					empty="No package jobs."
					columns={[
						{ key: 'server', label: 'Server', value: (row) => row.serverName },
						{
							key: 'operation',
							label: 'Operation',
							value: (row) =>
								[actionLabels[row.action], row.package].filter(Boolean).join(' · '),
						},
						{
							key: 'window',
							label: 'Earliest start',
							value: (row) => new Date(row.start).toLocaleString(),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => row.status,
							render: (row) => (
								<span className="capitalize">
									{row.status}
									{row.detail && ` · ${row.detail.replaceAll('_', ' ')}`}
								</span>
							),
						},
						{
							key: 'id',
							label: 'Job ID',
							value: (row) => row.id,
							render: (row) => <code className="text-xs">{row.id}</code>,
						},
						{
							key: 'cancel',
							label: 'Manage',
							value: () => '',
							render: (row) =>
								row.status === 'queued' && (
									<Button
										variant="outline"
										type="button"
										onClick={() =>
											confirm({
												title: 'Cancel package job?',
												message: `Cancel the queued operation for ${row.serverName}.`,
												label: 'Cancel job',
												action: async () => {
													unwrap(
														await cancelPackageJob({ data: row.id }),
													);
													await cache.invalidateQueries({
														queryKey: jobsKey,
													});
												},
											})
										}
									>
										Cancel
									</Button>
								),
						},
					]}
				/>
			</section>
		</div>
	);
}
