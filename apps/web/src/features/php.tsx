import { useState } from 'react';
import {
	Badge,
	DataTable,
	DemoNote,
	FieldsForm,
	Metric,
	Modal,
	NavLink,
	PageHeader,
	useFeedback,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Plus, Terminal } from '@/components/ui/icons';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useMock } from '@/lib/mock/context';
import { phpCatalog } from '@/lib/mock/types';

export function PhpPage() {
	const { state, service } = useMock();
	const { run, confirm, notify, busy } = useFeedback();
	const [serverId, setServerId] = useState('all');
	const [status, setStatus] = useState('All versions');
	const [open, setOpen] = useState(false);
	const servers = service.list('servers');
	const rows = servers
		.filter((server) => serverId === 'all' || server.id === serverId)
		.flatMap((server) =>
			phpCatalog.map((version) => {
				const installation = state.php.find(
					(item) => item.serverId === server.id && item.version === version,
				);
				const websites = service.phpWebsites(server.id, version);
				return {
					id: `${server.id}-${version}`,
					server,
					version,
					installation,
					websites,
					status: installation?.status ?? 'Not installed',
				};
			}),
		)
		.filter(
			(row) =>
				status === 'All versions' ||
				(status === 'Installed'
					? row.status === 'Installed'
					: row.status === 'Not installed'),
		);
	const available = (id: string) =>
		phpCatalog.filter(
			(version) =>
				!state.php.some((item) => item.serverId === id && item.version === version),
		);
	const initialServer = serverId === 'all' ? (servers[0]?.id ?? '') : serverId;
	return (
		<>
			<PageHeader
				eyebrow="Runtimes"
				title="PHP versions"
				description="Manage PHP installations and defaults across your servers."
			>
				<Button onClick={() => setOpen(true)} disabled={servers.length === 0}>
					<Plus size={14} />
					Install PHP version
				</Button>
			</PageHeader>
			<div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
				<Metric
					label="Installed versions"
					value={state.php.filter((item) => item.status === 'Installed').length}
					detail="Across all servers"
					icon={<Terminal size={15} />}
				/>
				<Metric
					label="Servers with PHP"
					value={
						new Set(
							state.php
								.filter((item) => item.status === 'Installed')
								.map((item) => item.serverId),
						).size
					}
					detail={`${servers.length} servers in the workspace`}
				/>
				<Metric
					label="PHP websites"
					value={
						service
							.list('websites')
							.filter((site) =>
								['WordPress', 'PHP application'].includes(
									site.config.runtime ?? '',
								),
							).length
					}
					detail="WordPress and PHP applications"
				/>
				<Metric
					label="Default versions"
					value={state.php.filter((item) => item.isDefault).length}
					detail="One default per configured server"
				/>
			</div>
			<DemoNote>
				Installation and removal are simulated. Defaults apply to new websites only;
				existing sites keep their selected PHP version. This catalog is demo data, not a
				security-support recommendation.
			</DemoNote>
			<DataTable
				rows={rows}
				searchLabel="Search PHP versions or servers…"
				columns={[
					{
						key: 'version',
						label: 'PHP version',
						value: (row) => row.version,
						render: (row) => (
							<span className="inline-flex gap-2 items-center">
								<Terminal size={14} />
								PHP {row.version}
							</span>
						),
					},
					{
						key: 'server',
						label: 'Server',
						value: (row) => row.server.name,
						render: (row) => (
							<NavLink href={`/servers/${row.server.id}`}>{row.server.name}</NavLink>
						),
					},
					{
						key: 'status',
						label: 'Installation',
						value: (row) => row.status,
						render: (row) => <Badge status={row.status} />,
					},
					{
						key: 'default',
						label: 'Default',
						value: (row) => (row.installation?.isDefault ? 'Server default' : '—'),
					},
					{
						key: 'usage',
						label: 'Websites using this version',
						value: (row) => row.websites.map((site) => site.name).join(', ') || 'None',
						render: (row) => (
							<div className="flex flex-col gap-1">
								{row.websites.length ? (
									row.websites.map((site) => (
										<NavLink
											key={site.id}
											href={`/websites/${site.id}/settings`}
										>
											{site.name}
										</NavLink>
									))
								) : (
									<span className="text-muted-foreground">None</span>
								)}
							</div>
						),
					},
					{
						key: 'availability',
						label: 'Removal availability',
						value: (row) =>
							!row.installation
								? '—'
								: row.websites.length
									? 'Migrate websites first'
									: row.installation.isDefault
										? 'Choose another default'
										: 'Available',
					},
				]}
				filter={
					<>
						<SearchableSelect
							aria-label="Filter PHP by server"
							value={serverId}
							onChange={(e) => setServerId(e.target.value)}
						>
							<option value="all">All servers</option>
							{servers.map((server) => (
								<option key={server.id} value={server.id}>
									{server.name}
								</option>
							))}
						</SearchableSelect>
						<SearchableSelect
							aria-label="Filter PHP installation"
							value={status}
							onChange={(e) => setStatus(e.target.value)}
						>
							{['All versions', 'Installed', 'Not installed'].map((value) => (
								<option key={value}>{value}</option>
							))}
						</SearchableSelect>
					</>
				}
				actions={(row) =>
					!row.installation
						? [
								{
									label: `Install PHP ${row.version}`,
									disabled: busy,
									onClick: () => {
										void run(
											() => service.installPhp(row.server.id, row.version),
											`PHP ${row.version} installation simulated on ${row.server.name}.`,
										);
									},
								},
							]
						: [
								{
									label: 'Set as server default',
									disabled:
										busy ||
										row.status !== 'Installed' ||
										row.installation.isDefault,
									onClick: () => {
										void run(
											() => service.setDefaultPhp(row.installation?.id ?? ''),
											'Default updated for new websites. Existing sites are unchanged.',
										);
									},
								},
								{
									label: 'Remove PHP version',
									danger: true,
									disabled:
										busy ||
										row.status !== 'Installed' ||
										row.installation.isDefault ||
										row.websites.length > 0,
									onClick: () =>
										confirm({
											title: `Remove PHP ${row.version}?`,
											message: `This removes the mock installation from ${row.server.name}. No packages or websites will be changed.`,
											label: 'Simulate removal',
											action: () =>
												service.removePhp(row.installation?.id ?? ''),
										}),
								},
							]
				}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title="Install PHP version"
				description="Select a server and a demo version. No server packages are installed."
			>
				<FieldsForm
					fields={(values) => [
						{
							name: 'serverId',
							label: 'Server',
							required: true,
							options: servers.map((server) => ({
								value: server.id,
								label: server.name,
							})),
						},
						{
							name: 'version',
							label: 'PHP version',
							required: true,
							options: [
								{
									value: '',
									label: available(values.serverId ?? '').length
										? 'Select a version'
										: 'All demo versions are installed',
								},
								...available(values.serverId ?? '').map((version) => ({
									value: version,
									label: `PHP ${version}`,
								})),
							],
						},
					]}
					normalizeValues={(values, field) =>
						field === 'serverId'
							? { ...values, version: available(values.serverId ?? '')[0] ?? '' }
							: values
					}
					initial={{
						serverId: initialServer,
						version: available(initialServer)[0] ?? '',
					}}
					submit="Simulate installation"
					onSave={async (values) => {
						await service.installPhp(values.serverId ?? '', values.version ?? '');
						setOpen(false);
						notify(
							'PHP installation simulated. The version is available in website forms.',
						);
					}}
				/>
			</Modal>
		</>
	);
}
