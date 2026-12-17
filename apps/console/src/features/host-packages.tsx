import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Card, DataTable, translateStatus, useFeedback } from '@/components/shared/ui';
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
import { m } from '@/paraglide/messages';
import { getLocale } from '@/paraglide/runtime';

const jobsKey = ['host-package-jobs'];
const actionLabels = {
	upgrade: () => m.packages_action_upgrade(),
	security: () => m.packages_action_security(),
	upgrade_package: () => m.packages_action_upgrade_package(),
	install: () => m.packages_action_install(),
	remove: () => m.packages_action_remove(),
} as const;
type Action = keyof typeof actionLabels;

export function HostPackages() {
	const [open, setOpen] = useState(false);
	return (
		<Card title={m.packages_card_title()}>
			<Button
				variant="outline"
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{open ? m.packages_hide() : m.packages_manage()}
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
	const locale = getLocale();
	const startTime = new Date(start);
	const endTime = new Date(end);
	const validWindow =
		startTime.getTime() > Date.now() &&
		endTime.getTime() > startTime.getTime() &&
		endTime.getTime() - startTime.getTime() <= 24 * 60 * 60 * 1000;
	function submit(event: FormEvent) {
		event.preventDefault();
		if (scheduled && !validWindow) return;
		const timing = scheduled
			? m.packages_confirm_scheduled({
					start: startTime.toLocaleString(locale),
					end: endTime.toLocaleString(locale),
					zone,
				})
			: m.packages_confirm_immediate();
		confirm({
			title: m.packages_confirm_title({
				action: actionLabels[action](),
				target: targetName ?? m.packages_all_servers_target(),
			}),
			message: m.packages_confirm_body({ timing }),
			label: m.packages_confirm_button(),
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
						<span>{m.packages_target_server()}</span>
						<SearchableSelect
							aria-label={m.packages_target_server()}
							value={target}
							onChange={(event) => setTarget(event.target.value)}
						>
							<option value="">{m.packages_all_servers()}</option>
							{query.data?.hosts.map((host) => (
								<option key={host.id} value={host.id}>
									{host.name}
								</option>
							))}
						</SearchableSelect>
					</label>
					<label className="grid gap-1.5 text-sm">
						<span>{m.packages_operation()}</span>
						<SearchableSelect
							aria-label={m.packages_operation()}
							value={action}
							onChange={(event) => setAction(event.target.value as Action)}
						>
							{(Object.entries(actionLabels) as [Action, () => string][]).map(
								([value, getLabel]) => (
									<option key={value} value={value}>
										{getLabel()}
									</option>
								),
							)}
						</SearchableSelect>
					</label>
				</div>
				{packageChange && (
					<label className="grid gap-1.5 text-sm">
						<span>{m.packages_exact_name()}</span>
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
					{m.packages_schedule_window()}
				</label>
				{scheduled && (
					<div className="space-y-2">
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="grid gap-1.5 text-sm">
								<span>{m.packages_earliest_start()}</span>
								<Input
									type="datetime-local"
									value={start}
									onChange={(event) => setStart(event.target.value)}
									required
								/>
							</label>
							<label className="grid gap-1.5 text-sm">
								<span>{m.packages_latest_start()}</span>
								<Input
									type="datetime-local"
									value={end}
									onChange={(event) => setEnd(event.target.value)}
									required
								/>
							</label>
						</div>
						<p className="text-sm text-muted-foreground">
							{m.packages_timezone_note({ zone })}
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
					{scheduled ? m.packages_schedule_operation() : m.packages_review_operation()}
				</Button>
				{query.error && <FieldError>{query.error.message}</FieldError>}
			</form>

			{target && (
				<section className="space-y-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h3 className="font-semibold">
							{showUpdates
								? m.packages_available_updates()
								: m.packages_installed_packages()}
						</h3>
						<Button
							variant="outline"
							type="button"
							aria-pressed={showUpdates}
							onClick={() => setShowUpdates(!showUpdates)}
						>
							{showUpdates ? m.packages_show_installed() : m.packages_show_updates()}
						</Button>
						<Button
							variant="outline"
							type="button"
							disabled={inventory.isFetching}
							onClick={() => void inventory.refetch()}
						>
							{m.packages_refresh_inventory()}
						</Button>
					</div>
					{inventory.isFetching && <p role="status">{m.packages_reading_inventory()}</p>}
					{inventory.error && <FieldError>{inventory.error.message}</FieldError>}
					{inventory.data && (
						<>
							<p className="text-sm text-muted-foreground">
								{showUpdates ? m.packages_from_cache_prefix() : ''}
								{m.packages_manager_label({
									manager: inventory.data.manager.toUpperCase(),
								})}
								{inventory.data.rebootRequired ? m.packages_reboot_required() : ''}
								{inventory.data.security ? '' : m.packages_security_note()}
								{inventory.data.truncated ? m.packages_truncated_note() : ''}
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
										? m.packages_search_updates()
										: m.packages_search_installed()
								}
								empty={
									showUpdates
										? inventory.data.updates
											? m.packages_empty_updates()
											: m.packages_empty_updates_unavailable()
										: m.packages_empty_installed()
								}
								columns={[
									{
										key: 'name',
										label: m.packages_col_package(),
										value: (row) => row.name,
									},
									{
										key: 'version',
										label: showUpdates
											? m.packages_col_available_version()
											: m.packages_col_installed_version(),
										value: (row) => row.version,
									},
								]}
							/>
						</>
					)}
				</section>
			)}

			<section className="space-y-3">
				<h3 className="font-semibold">{m.packages_jobs_title()}</h3>
				<DataTable
					rows={query.data?.jobs ?? []}
					empty={m.packages_jobs_empty()}
					columns={[
						{
							key: 'server',
							label: m.github_server_label(),
							value: (row) => row.serverName,
						},
						{
							key: 'operation',
							label: m.packages_col_operation(),
							value: (row) =>
								[actionLabels[row.action](), row.package]
									.filter(Boolean)
									.join(' · '),
						},
						{
							key: 'window',
							label: m.packages_earliest_start(),
							value: (row) => new Date(row.start).toLocaleString(locale),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => translateStatus(row.status),
							render: (row) => (
								<span>
									{translateStatus(row.status)}
									{row.detail && ` · ${row.detail.replaceAll('_', ' ')}`}
								</span>
							),
						},
						{
							key: 'id',
							label: m.packages_col_job_id(),
							value: (row) => row.id,
							render: (row) => <code className="text-xs">{row.id}</code>,
						},
						{
							key: 'cancel',
							label: m.packages_col_manage(),
							value: () => '',
							render: (row) =>
								row.status === 'queued' && (
									<Button
										variant="outline"
										type="button"
										onClick={() =>
											confirm({
												title: m.packages_cancel_title(),
												message: m.packages_cancel_message({
													server: row.serverName,
												}),
												label: m.packages_cancel_button(),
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
										{m.common_cancel()}
									</Button>
								),
						},
					]}
				/>
			</section>
		</div>
	);
}
