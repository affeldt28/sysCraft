import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	DateText,
	Empty,
	FieldsForm,
	Modal,
	NavLink,
	PageHeader,
	Tabs,
	useFeedback,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Archive, Plus } from '@/components/ui/icons';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useMock } from '@/lib/mock/context';
import type { Schedule, Storage } from '@/lib/mock/types';
export function BackupTabs({ active }: { active: string }) {
	return (
		<Tabs
			active={active}
			items={[
				{ label: 'All backups', href: '/backups' },
				{ label: 'Schedules', href: '/backups/schedules' },
				{ label: 'Storage destinations', href: '/backups/storage' },
			]}
		/>
	);
}
export function BackupsView({ sourceId }: { sourceId?: string }) {
	const { state, service } = useMock();
	const { confirm, busy } = useFeedback();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const [status, setStatus] = useState('All statuses');
	const sources = state.resources.filter(
		(r) => r.kind !== 'servers' && (!sourceId || r.id === sourceId),
	);
	const rows = state.backups.filter(
		(b) =>
			(!sourceId || b.sourceId === sourceId) &&
			(status === 'All statuses' || b.status === status),
	);
	return (
		<>
			{!sourceId && (
				<>
					<PageHeader
						title="Backups"
						description="Review backup records across your workspace."
					>
						<Button onClick={() => setOpen(true)}>
							<Plus size={14} />
							Create backup
						</Button>
					</PageHeader>
					<BackupTabs active="/backups" />
				</>
			)}
			{sourceId && (
				<div className="flex justify-between items-center mb-5">
					<h2>Backup history</h2>
					<Button onClick={() => setOpen(true)}>
						<Plus size={14} />
						Create backup
					</Button>
				</div>
			)}

			<DataTable
				rows={rows}
				searchLabel="Search backups…"
				columns={[
					{
						key: 'source',
						label: 'Source',
						value: (b) => b.sourceName,
						render: (b) => (
							<NavLink
								href={`/backups/${b.id}`}
								className="inline-flex gap-2 items-center"
							>
								<Archive size={14} />
								{b.sourceName}
							</NavLink>
						),
					},
					{ key: 'kind', label: 'Resource type', value: (b) => b.kind },
					{
						key: 'status',
						label: 'Status',
						value: (b) => b.status,
						render: (b) => <Badge status={b.status} />,
					},
					{ key: 'size', label: 'Size', value: (b) => b.size },
					{
						key: 'created',
						label: 'Created',
						value: (b) => b.created,
						render: (b) => <DateText value={b.created} />,
					},
					{
						key: 'storage',
						label: 'Destination',
						value: (b) =>
							state.storage.find((s) => s.id === b.storageId)?.name ??
							'Removed destination',
					},
				]}
				filter={
					<SearchableSelect
						aria-label="Filter backup status"
						value={status}
						onChange={(e) => setStatus(e.target.value)}
					>
						{['All statuses', 'Completed', 'Creating', 'Restoring'].map((s) => (
							<option key={s}>{s}</option>
						))}
					</SearchableSelect>
				}
				actions={(b) => [
					{
						label: 'View backup',
						onClick: () => {
							void navigate({ to: `/backups/${b.id}` as '/' });
						},
					},
					{
						label: 'Restore',
						disabled: busy || b.status !== 'Completed' || !service.get(b.sourceId),
						onClick: () =>
							confirm({
								title: 'Restore this backup?',
								message:
									'No files will be restored or overwritten. This demonstrates a restore confirmation and progress state only.',
								label: 'Restore',
								action: () => service.restore(b.id),
							}),
					},
					{
						label: 'Delete backup record',
						danger: true,
						disabled: b.status !== 'Completed',
						onClick: () =>
							confirm({
								title: 'Delete backup record?',
								message: 'This removes the selected backup record.',
								label: 'Delete record',
								action: () => service.deleteBackup(b.id),
							}),
					},
				]}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title="Create backup"
				description="Configure a backup record."
			>
				<FieldsForm
					fields={[
						{
							name: 'sourceId',
							label: 'Source resource',
							required: true,
							options: [
								{ value: '', label: 'Select a resource' },
								...sources.map((r) => ({
									value: r.id,
									label: `${r.name} · ${r.kind}`,
								})),
							],
						},
						{
							name: 'storageId',
							label: 'Storage destination',
							required: true,
							options: state.storage.map((s) => ({ value: s.id, label: s.name })),
						},
					]}
					initial={{
						sourceId: sourceId ?? sources[0]?.id ?? '',
						storageId: state.storage[0]?.id ?? '',
					}}
					submit="Create backup"
					onSave={async (values) => {
						await service.backup(values.sourceId ?? '', values.storageId ?? '');
						setOpen(false);
					}}
				/>
			</Modal>
		</>
	);
}
export function BackupDetail({ id }: { id: string }) {
	const { state, service } = useMock();
	const { confirm } = useFeedback();
	const backup = state.backups.find((b) => b.id === id);
	if (!backup)
		return (
			<Empty title="Backup not found" description="This backup record may have been removed.">
				<NavLink href="/backups">Back to backups</NavLink>
			</Empty>
		);
	return (
		<>
			<PageHeader title={backup.sourceName} description={`Snapshot ${backup.id}`}>
				<Badge status={backup.status} />
				<Button
					disabled={backup.status !== 'Completed' || !service.get(backup.sourceId)}
					onClick={() =>
						confirm({
							title: 'Restore?',
							message: 'This does not restore any real data. ',
							action: () => service.restore(id),
							label: 'Restore',
						})
					}
				>
					Restore
				</Button>
			</PageHeader>
			<Card title="Backup information">
				<dl className="grid grid-cols-2 gap-[18px] md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
					<div>
						<dt>Source</dt>
						<dd>
							{service.get(backup.sourceId) ? (
								<NavLink href={`/${backup.kind}/${backup.sourceId}`}>
									{backup.sourceName}
								</NavLink>
							) : (
								'Source removed · Historical record'
							)}
						</dd>
					</div>
					<div>
						<dt>Size</dt>
						<dd>{backup.size}</dd>
					</div>
					<div>
						<dt>Created</dt>
						<dd>
							<DateText value={backup.created} />
						</dd>
					</div>
					<div>
						<dt>Storage</dt>
						<dd>{state.storage.find((s) => s.id === backup.storageId)?.name}</dd>
					</div>
				</dl>
				{backup.status !== 'Completed' && (
					<div role="status" className="mt-6">
						<p className="text-sm">Processing {backup.status.toLowerCase()}…</p>
						<div className="mt-1.5 h-[3px] overflow-hidden rounded-sm bg-muted [&>div]:h-full [&>div]:rounded-sm [&>div]:bg-chart-1 mt-3">
							<div className="w-2/3 animate-pulse" />
						</div>
					</div>
				)}
			</Card>
		</>
	);
}
export function BackupSchedules() {
	const { state, service } = useMock();
	const { confirm, notify } = useFeedback();
	const [editing, setEditing] = useState<Schedule | null>(null);
	const [open, setOpen] = useState(false);
	const sources = state.resources.filter((r) => r.kind !== 'servers');
	return (
		<>
			<PageHeader
				title="Backup schedules"
				description="Configure backup schedules and retention."
			>
				<Button
					onClick={() => {
						setEditing(null);
						setOpen(true);
					}}
				>
					<Plus size={14} />
					Add schedule
				</Button>
			</PageHeader>
			<BackupTabs active="/backups/schedules" />
			<DataTable
				rows={state.schedules}
				searchLabel="Search schedules…"
				columns={[
					{ key: 'name', label: 'Schedule', value: (s) => s.name },
					{
						key: 'source',
						label: 'Source',
						value: (s) => service.get(s.sourceId)?.name ?? 'Removed',
					},
					{ key: 'frequency', label: 'Frequency', value: (s) => s.frequency },
					{ key: 'retention', label: 'Retention', value: (s) => `${s.retention} copies` },
					{
						key: 'enabled',
						label: 'Status',
						value: (s) => (s.enabled ? 'Enabled' : 'Disabled'),
						render: (s) => <Badge status={s.enabled ? 'Enabled' : 'Disabled'} />,
					},
				]}
				actions={(s) => [
					{
						label: 'Edit',
						onClick: () => {
							setEditing(s);
							setOpen(true);
						},
					},
					{
						label: s.enabled ? 'Disable' : 'Enable',
						onClick: () => {
							service.toggleSchedule(s.id);
							notify('Schedule updated.');
						},
					},
					{
						label: 'Delete',
						danger: true,
						onClick: () =>
							confirm({
								title: 'Delete schedule?',
								message: 'This removes the selected schedule.',
								action: () => service.deleteSchedule(s.id),
							}),
					},
				]}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title={editing ? 'Edit schedule' : 'Add schedule'}
			>
				<FieldsForm
					key={editing?.id ?? 'new'}
					fields={[
						{ name: 'name', label: 'Schedule name', required: true },
						{
							name: 'sourceId',
							label: 'Source',
							required: true,
							options: sources.map((r) => ({ value: r.id, label: r.name })),
						},
						{
							name: 'frequency',
							label: 'Frequency',
							options: ['Daily at 02:00', 'Every 6 hours', 'Weekly on Sunday'],
						},
						{
							name: 'retention',
							label: 'Copies to retain',
							type: 'number',
							min: 1,
							required: true,
						},
						{
							name: 'storageId',
							label: 'Destination',
							options: state.storage.map((s) => ({ value: s.id, label: s.name })),
						},
					]}
					initial={
						editing
							? {
									name: editing.name,
									sourceId: editing.sourceId,
									frequency: editing.frequency,
									retention: editing.retention,
									storageId: editing.storageId,
								}
							: {
									name: '',
									sourceId: sources[0]?.id ?? '',
									frequency: 'Daily at 02:00',
									retention: '7',
									storageId: state.storage[0]?.id ?? '',
								}
					}
					onSave={(values) => {
						service.saveSchedule(
							{
								name: values.name ?? '',
								sourceId: values.sourceId ?? '',
								frequency: values.frequency ?? '',
								retention: values.retention ?? '',
								storageId: values.storageId ?? '',
								enabled: editing?.enabled ?? true,
							},
							editing?.id,
						);
						setOpen(false);
						notify('Schedule saved.');
					}}
				/>
			</Modal>
		</>
	);
}
export function BackupStorage() {
	const { state, service } = useMock();
	const { confirm, notify } = useFeedback();
	const [editing, setEditing] = useState<Storage | null>(null);
	const [open, setOpen] = useState(false);
	return (
		<>
			<PageHeader
				title="Storage destinations"
				description="Manage backup storage destinations."
			>
				<Button
					onClick={() => {
						setEditing(null);
						setOpen(true);
					}}
				>
					<Plus size={14} />
					Add destination
				</Button>
			</PageHeader>
			<BackupTabs active="/backups/storage" />
			<DataTable
				rows={state.storage}
				searchLabel="Search destinations…"
				columns={[
					{ key: 'name', label: 'Name', value: (s) => s.name },
					{ key: 'type', label: 'Type', value: (s) => s.type },
					{ key: 'path', label: 'Destination', value: (s) => s.path },
				]}
				actions={(s) => [
					{
						label: 'Edit',
						onClick: () => {
							setEditing(s);
							setOpen(true);
						},
					},
					{
						label: 'Delete',
						danger: true,
						onClick: () =>
							confirm({
								title: 'Remove destination?',
								message:
									'Referenced destinations cannot be removed until their backup records and schedules are deleted.',
								action: () => service.deleteStorage(s.id),
							}),
					},
				]}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title={editing ? 'Edit destination' : 'Add destination'}
			>
				<FieldsForm
					key={editing?.id ?? 'new'}
					fields={[
						{ name: 'name', label: 'Destination name', required: true },
						{
							name: 'type',
							label: 'Storage type',
							options: ['Local directory', 'S3 compatible'],
						},
						{
							name: 'path',
							label: 'Path or bucket URL',
							required: true,
							placeholder: '/var/lib/syscraft/backups',
						},
					]}
					initial={
						editing ? { ...editing } : { name: '', type: 'Local directory', path: '' }
					}
					onSave={(values) => {
						service.saveStorage(
							{
								name: values.name ?? '',
								type: values.type ?? '',
								path: values.path ?? '',
							},
							editing?.id,
						);
						setOpen(false);
						notify('Destination saved.');
					}}
				/>
			</Modal>
		</>
	);
}
