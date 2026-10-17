import { useState } from 'react';
import { MetricsChart } from '@/components/shared/charts';
import {
	Badge,
	Card,
	DataTable,
	DateText,
	DemoNote,
	FieldsForm,
	Metric,
	Modal,
	NavLink,
	PageHeader,
	Tabs,
	useFeedback,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import {
	Activity as ActivityIcon,
	Plus,
	ScanSearch,
	ShieldAlert,
	ShieldCheck,
} from '@/components/ui/icons';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useMock } from '@/lib/mock/context';
import { Timeline } from './resources';
export function SecurityPage({ tab = 'overview' }: { tab?: string }) {
	const { state, service } = useMock();
	const { confirm, notify } = useFeedback();
	const [open, setOpen] = useState(false);
	const [category, setCategory] = useState('All categories');
	const current = tab === 'overview' ? '/security' : `/security/${tab}`;
	return (
		<>
			<PageHeader
				eyebrow="Protection"
				title="Security"
				description="A preview of future CrowdSec protection. No traffic is inspected or blocked."
			>
				<Badge status={state.settings.protection ? 'Enabled' : 'Disabled'} />
				<Button onClick={() => setOpen(true)}>
					<Plus size={14} />
					Add decision
				</Button>
			</PageHeader>
			<Tabs
				active={current}
				items={[
					{ label: 'Overview', href: '/security' },
					{ label: 'Decisions', href: '/security/decisions' },
					{ label: 'Activity', href: '/security/activity' },
					{ label: 'Settings', href: '/security/settings' },
				]}
			/>
			{tab === 'settings' ? (
				<div className="max-w-3xl">
					<Card>
						<FieldsForm
							title="Protection configuration"
							fields={[
								{
									name: 'protection',
									label: 'Protection preview',
									options: ['Enabled', 'Disabled'],
								},
								{
									name: 'detection',
									label: 'Detection profile',
									options: ['Balanced', 'Conservative', 'Strict'],
								},
							]}
							initial={{
								protection: state.settings.protection ? 'Enabled' : 'Disabled',
								detection: state.settings.detection,
							}}
							onSave={(values) =>
								service.saveSettings({
									protection: values.protection === 'Enabled',
									detection: values.detection,
								})
							}
						/>
						<DemoNote>
							These settings do not configure a firewall or connect to CrowdSec.
						</DemoNote>
					</Card>
				</div>
			) : tab === 'activity' ? (
				<ActivityPage security embedded />
			) : (
				<>
					{tab === 'overview' && (
						<>
							<div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
								<Metric
									label="Protection preview"
									value={state.settings.protection ? 'Enabled' : 'Off'}
									detail="No real protection is active"
									icon={<ShieldCheck size={15} />}
								/>
								<Metric
									label="Blocked IPs (mock)"
									value={state.decisions.length}
									detail="Simulated decisions"
									icon={<ShieldAlert size={15} />}
								/>
								<Metric
									label="Detection categories"
									value={new Set(state.decisions.map((d) => d.category)).size}
									detail="Preview classification"
									icon={<ScanSearch size={15} />}
								/>
								<Metric
									label="Events today (mock)"
									value={
										state.activity.filter((a) => a.type === 'Security').length +
										48
									}
									detail="Deterministic demo baseline"
									icon={<ActivityIcon size={15} />}
								/>
							</div>
							<div className="grid lg:grid-cols-2 gap-5 mb-6">
								<MetricsChart title="Security activity" mode="security" />
								<Card title="Detection categories">
									<div className="space-y-5">
										{[
											'Brute force',
											'HTTP scanning',
											'Credential stuffing',
										].map((name, i) => (
											<div key={name}>
												<div className="flex justify-between text-xs mb-2">
													<span>{name}</span>
													<span className="text-muted-foreground">
														{[38, 24, 12][i]} demo events
													</span>
												</div>
												<div className="usage-track">
													<div style={{ width: `${[72, 46, 24][i]}%` }} />
												</div>
											</div>
										))}
									</div>
									<div className="mt-6 pt-4 border-t">
										<NavLink href="/security/activity" className="text-xs">
											View security timeline →
										</NavLink>
									</div>
								</Card>
							</div>
						</>
					)}
					<DataTable
						rows={state.decisions.filter(
							(d) => category === 'All categories' || d.category === category,
						)}
						searchLabel="Search decisions…"
						columns={[
							{
								key: 'ip',
								label: 'IP address',
								value: (d) => d.ip,
								render: (d) => <code>{d.ip}</code>,
							},
							{
								key: 'category',
								label: 'Detection category',
								value: (d) => d.category,
							},
							{ key: 'action', label: 'Decision', value: () => 'Block (simulated)' },
							{ key: 'duration', label: 'Duration', value: (d) => d.duration },
							{
								key: 'created',
								label: 'Created',
								value: (d) => d.created,
								render: (d) => <DateText value={d.created} />,
							},
						]}
						filter={
							<SearchableSelect
								aria-label="Filter detection category"
								value={category}
								onChange={(e) => setCategory(e.target.value)}
							>
								{[
									'All categories',
									'Brute force',
									'HTTP scanning',
									'Credential stuffing',
									'Manual',
								].map((c) => (
									<option key={c}>{c}</option>
								))}
							</SearchableSelect>
						}
						actions={(d) => [
							{
								label: 'Remove decision',
								danger: true,
								onClick: () =>
									confirm({
										title: 'Remove blocking decision?',
										message:
											'No real IP is blocked. This only removes a demo decision.',
										action: () => service.removeDecision(d.id),
									}),
							},
						]}
					/>
					{tab === 'overview' && (
						<div className="mt-6">
							<Card title="Recent security and workspace events">
								<Timeline />
							</Card>
						</div>
					)}
				</>
			)}
			<Modal
				open={open}
				onOpenChange={setOpen}
				title="Add blocking decision"
				description="Demo only. This does not alter firewall rules or CrowdSec decisions."
			>
				<FieldsForm
					fields={[
						{
							name: 'ip',
							label: 'IPv4 address',
							required: true,
							placeholder: '203.0.113.42',
						},
						{
							name: 'category',
							label: 'Category',
							options: [
								'Manual',
								'Brute force',
								'HTTP scanning',
								'Credential stuffing',
							],
						},
						{
							name: 'duration',
							label: 'Duration',
							options: ['1 hour', '4 hours', '24 hours', '7 days'],
						},
					]}
					initial={{ ip: '', category: 'Manual', duration: '24 hours' }}
					submit="Add mock decision"
					onSave={(values) => {
						service.decision({
							ip: values.ip ?? '',
							category: values.category ?? 'Manual',
							duration: values.duration ?? '24 hours',
						});
						setOpen(false);
						notify('Blocking decision simulated. No traffic was blocked.');
					}}
				/>
			</Modal>
			<DemoNote />
		</>
	);
}
export function ActivityPage({
	security = false,
	embedded = false,
}: {
	security?: boolean;
	embedded?: boolean;
}) {
	const { state } = useMock();
	const [type, setType] = useState('All events');
	const [detail, setDetail] = useState<string | null>(null);
	const rows = state.activity.filter(
		(a) => (!security || a.type === 'Security') && (type === 'All events' || a.type === type),
	);
	const current = state.activity.find((a) => a.id === detail);
	return (
		<>
			{!embedded && (
				<PageHeader
					eyebrow="Audit trail"
					title="Activity"
					description="A session timeline of simulated workspace changes."
				/>
			)}
			<DataTable
				rows={rows}
				searchLabel="Search activity…"
				initialSort="time"
				columns={[
					{
						key: 'time',
						label: 'Timestamp (UTC)',
						value: (a) => a.timestamp,
						render: (a) => <DateText value={a.timestamp} />,
					},
					{ key: 'type', label: 'Event type', value: (a) => a.type },
					{
						key: 'resource',
						label: 'Resource',
						value: (a) => a.resource,
						render: (a) =>
							a.kind && a.resourceId ? (
								<NavLink href={`/${a.kind}/${a.resourceId}`}>{a.resource}</NavLink>
							) : (
								a.resource
							),
					},
					{ key: 'actor', label: 'Actor', value: (a) => a.actor },
					{
						key: 'result',
						label: 'Result',
						value: (a) => a.result,
						render: (a) => <Badge status={a.result} />,
					},
				]}
				filter={
					<SearchableSelect
						aria-label="Filter event type"
						value={type}
						onChange={(e) => setType(e.target.value)}
					>
						{['All events', ...new Set(state.activity.map((a) => a.type))].map((t) => (
							<option key={t}>{t}</option>
						))}
					</SearchableSelect>
				}
				actions={(a) => [{ label: 'View event details', onClick: () => setDetail(a.id) }]}
			/>
			<Modal
				open={!!detail}
				onOpenChange={(open) => {
					if (!open) setDetail(null);
				}}
				title={current?.type ?? 'Event details'}
				description={current?.details}
			>
				<dl className="key-values">
					<div>
						<dt>Resource</dt>
						<dd>{current?.resource}</dd>
					</div>
					<div>
						<dt>Actor</dt>
						<dd>{current?.actor}</dd>
					</div>
					<div>
						<dt>Time (UTC)</dt>
						<dd>{current && new Date(current.timestamp).toISOString()}</dd>
					</div>
					<div>
						<dt>Result</dt>
						<dd>{current?.result}</dd>
					</div>
				</dl>
			</Modal>
		</>
	);
}
export function NotificationsPage() {
	const { state, service } = useMock();
	const { confirm } = useFeedback();
	const [category, setCategory] = useState('All categories');
	const [read, setRead] = useState('All notifications');
	return (
		<>
			<PageHeader title="Notifications" description="Updates from this demo workspace.">
				<Button
					variant="outline"
					onClick={() => service.markRead()}
					disabled={state.notifications.every((n) => n.read)}
				>
					Mark all as read
				</Button>
			</PageHeader>
			<DataTable
				rows={state.notifications.filter(
					(n) =>
						(category === 'All categories' || n.category === category) &&
						(read === 'All notifications' || (read === 'Unread' ? !n.read : n.read)),
				)}
				searchLabel="Search notifications…"
				columns={[
					{
						key: 'title',
						label: 'Notification',
						value: (n) => `${n.title} ${n.message}`,
						render: (n) => (
							<NavLink href={n.href} onClick={() => service.markRead(n.id)}>
								<span className="block">{n.title}</span>
								<span className="text-[10px] text-muted-foreground font-normal block mt-1 max-w-sm whitespace-normal">
									{n.message}
								</span>
							</NavLink>
						),
					},
					{ key: 'category', label: 'Category', value: (n) => n.category },
					{
						key: 'read',
						label: 'Status',
						value: (n) => (n.read ? 'Read' : 'Unread'),
						render: (n) => <Badge status={n.read ? 'Read' : 'Unread'} />,
					},
				]}
				filter={
					<>
						<SearchableSelect
							aria-label="Filter notification category"
							value={category}
							onChange={(e) => setCategory(e.target.value)}
						>
							{[
								'All categories',
								...new Set(state.notifications.map((n) => n.category)),
							].map((c) => (
								<option key={c}>{c}</option>
							))}
						</SearchableSelect>
						<SearchableSelect
							aria-label="Filter notification read status"
							value={read}
							onChange={(e) => setRead(e.target.value)}
						>
							{['All notifications', 'Unread', 'Read'].map((v) => (
								<option key={v}>{v}</option>
							))}
						</SearchableSelect>
					</>
				}
				actions={(n) => [
					{
						label: 'Mark as read',
						disabled: n.read,
						onClick: () => service.markRead(n.id),
					},
					{
						label: 'Delete notification',
						danger: true,
						onClick: () =>
							confirm({
								title: 'Delete notification?',
								message: 'This removes the notification from demo state.',
								action: () => service.deleteNotice(n.id),
							}),
					},
				]}
			/>
		</>
	);
}
