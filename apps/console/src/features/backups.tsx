import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	DateText,
	DemoNote,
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
						eyebrow="Data protection"
						title="Backups"
						description="Review simulated snapshots across your workspace."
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
			<DemoNote>
				No data is protected by this prototype. Backup records, progress, and restore
				operations are simulated.
			</DemoNote>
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
						label: 'Simulate restore',
						disabled: busy || b.status !== 'Completed' || !service.get(b.sourceId),
						onClick: () =>
							confirm({
								title: 'Simulate a restore?',
								message:
									'No files will be restored or overwritten. This demonstrates a restore confirmation and progress state only.',
								label: 'Simulate restore',
								action: () => service.restore(b.id),
							}),
					},
					{
						label: 'Delete backup record',
						danger: true,
						disabled: b.status !== 'Completed',
						onClick: () =>
							confirm({
								title: 'Delete demo backup?',
								message:
									'Only this mock backup record will be removed. No archive exists.',
								label: 'Delete record',
								action: () => service.deleteBackup(b.id),
							}),
					},
				]}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title="Create mock backup"
				description="This creates a demo record and simulates progress. No data is copied or protected."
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
					submit="Simulate backup"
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
			<Empty title="Backup not found" description="This mock backup may have been removed.">
				<NavLink href="/backups">Back to backups</NavLink>
			</Empty>
		);
	return (
		<>
			<PageHeader
				eyebrow="Backups"
				title={backup.sourceName}
				description={`Demo snapshot ${backup.id}`}
			>
				<Badge status={backup.status} />
				<Button
					disabled={backup.status !== 'Completed' || !service.get(backup.sourceId)}
					onClick={() =>
						confirm({
							title: 'Simulate restore?',
							message:
								'This does not restore any real data. It only simulates a restore workflow.',
							action: () => service.restore(id),
							label: 'Simulate restore',
						})
					}
				>
					Simulate restore
				</Button>
			</PageHeader>
			<Card title="Backup information">
				<dl className="key-values">
					<div>
						<dt>Source</dt>
						<dd>
							{service.get(backup.sourceId) ? (
								<NavLink href={`/${backup.kind}/${backup.sourceId}`}>
									{backup.sourceName}
								</NavLink>
							) : (
								'Source removed · historical demo record'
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
						<p className="text-sm">Simulating {backup.status.toLowerCase()}…</p>
						<div className="usage-track mt-3">
							<div className="w-2/3 animate-pulse" />
						</div>
					</div>
				)}
				<DemoNote>No data has been backed up. No downloadable archive exists.</DemoNote>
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
				description="Configure demo schedules and retention. Nothing runs in the background."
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
							notify('Demo schedule updated.');
						},
					},
					{
						label: 'Delete',
						danger: true,
						onClick: () =>
							confirm({
								title: 'Delete schedule?',
								message:
									'This removes a mock schedule. No running jobs are affected.',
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
						notify('Demo schedule saved.');
					}}
				/>
			</Modal>
			<DemoNote>
				Schedules are configuration previews. They never create real backups.
			</DemoNote>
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
				description="Mock backup storage configuration. No storage connections are made."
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
					{ key: 'path', label: 'Mock destination', value: (s) => s.path },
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
									'Referenced destinations cannot be removed until their demo backups and schedules are deleted.',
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
							options: ['Local directory', 'S3 compatible (mock)'],
						},
						{
							name: 'path',
							label: 'Mock path or bucket URL',
							required: true,
							placeholder: '/var/lib/ferrix/backups',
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
						notify('Demo destination saved.');
					}}
				/>
			</Modal>
			<DemoNote>No storage credentials are requested or retained.</DemoNote>
		</>
	);
}
