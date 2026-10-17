import { useState } from 'react';
import {
	Card,
	DataTable,
	DemoNote,
	FieldsForm,
	Modal,
	PageHeader,
	Tabs,
	useFeedback,
} from '@/components/shared/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { Plus } from '@/components/ui/icons';
import { useMock } from '@/lib/mock/context';
import type { Account } from '@/lib/mock/types';
export function AccountsView({ databaseId }: { databaseId?: string }) {
	const { state, service } = useMock();
	const { confirm, notify } = useFeedback();
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState<Account | null>(null);
	const rows = state.accounts.filter((a) =>
		databaseId ? a.databaseId === databaseId : !a.databaseId,
	);
	return (
		<>
			<div className="flex items-center justify-between gap-3 mb-5">
				<div>
					<h2>{databaseId ? 'Database users' : 'Workspace users'}</h2>
					<p className="text-xs text-muted-foreground mt-1">
						Mock identities and roles. No accounts or permissions are provisioned.
					</p>
				</div>
				<Button
					onClick={() => {
						setEditing(null);
						setOpen(true);
					}}
				>
					<Plus size={14} />
					Add user
				</Button>
			</div>
			<DataTable
				rows={rows}
				searchLabel="Search users…"
				columns={[
					{ key: 'name', label: 'Name', value: (a) => a.name },
					...(!databaseId
						? [{ key: 'email', label: 'Email', value: (a: Account) => a.email }]
						: []),
					{
						key: 'role',
						label: databaseId ? 'Privileges (mock)' : 'Role (mock)',
						value: (a) => a.role,
					},
				]}
				actions={(a) => [
					{
						label: 'Edit user',
						onClick: () => {
							setEditing(a);
							setOpen(true);
						},
					},
					{
						label: 'Remove user',
						danger: true,
						onClick: () =>
							confirm({
								title: 'Remove demo user?',
								message:
									'This only removes a mock identity. No permissions or real accounts are changed.',
								action: () => service.removeAccount(a.id),
							}),
					},
				]}
			/>
			<Modal
				open={open}
				onOpenChange={setOpen}
				title={editing ? 'Edit demo user' : 'Add demo user'}
			>
				<FieldsForm
					key={editing?.id ?? 'new'}
					fields={[
						{
							name: 'name',
							label: databaseId ? 'Username' : 'Full name',
							required: true,
						},
						...(!databaseId
							? [
									{
										name: 'email',
										label: 'Demo email',
										type: 'email',
										required: true,
									},
								]
							: []),
						{
							name: 'role',
							label: databaseId ? 'Mock privileges' : 'Mock role',
							options: databaseId
								? ['Read only', 'Read / write', 'All privileges']
								: ['Administrator', 'Operator', 'Viewer'],
						},
					]}
					initial={{
						name: editing?.name ?? '',
						email: editing?.email ?? '',
						role: editing?.role ?? (databaseId ? 'Read only' : 'Viewer'),
					}}
					onSave={(values) => {
						service.saveAccount(
							{
								name: values.name ?? '',
								email: values.email ?? '',
								role: values.role ?? '',
								databaseId,
							},
							editing?.id,
						);
						setOpen(false);
						notify('Mock user saved. No real access was granted.');
					}}
				>
					<DemoNote>
						{databaseId
							? 'Password placeholder: demo_password_not_valid. No real database credentials exist.'
							: 'Roles are labels only. Permission enforcement is not implemented.'}
					</DemoNote>
				</FieldsForm>
			</Modal>
		</>
	);
}
export function SettingsPage({ tab = 'general' }: { tab?: string }) {
	const { state, service } = useMock();
	const { notify, confirm } = useFeedback();
	const [tokensOpen, setTokensOpen] = useState(false);
	const [passwordKey, setPasswordKey] = useState(0);
	const settings = state.settings;
	const pages = ['general', 'appearance', 'account', 'users', 'api', 'advanced'];
	return (
		<>
			<PageHeader
				eyebrow="Workspace"
				title="Settings"
				description="Manage this prototype’s preferences and mock account settings."
			/>
			<Tabs
				active={`/settings/${tab}`}
				items={pages.map((page) => ({
					label: page === 'api' ? 'API tokens' : page[0]?.toUpperCase() + page.slice(1),
					href: `/settings/${page}`,
				}))}
			/>
			{tab === 'users' ? (
				<Card>
					<AccountsView />
				</Card>
			) : tab === 'api' ? (
				<>
					<div className="flex justify-between items-center mb-5">
						<h2>API token placeholders</h2>
						<Button onClick={() => setTokensOpen(true)}>
							<Plus size={14} />
							Add placeholder
						</Button>
					</div>
					<DemoNote>
						No tokens are generated. These fixed placeholders cannot authenticate any
						requests.
					</DemoNote>
					<DataTable
						rows={state.tokens}
						searchLabel="Search token placeholders…"
						columns={[
							{ key: 'label', label: 'Label', value: (t) => t.label },
							{
								key: 'value',
								label: 'Invalid placeholder',
								value: (t) => t.value,
								render: (t) => <code className="text-[10px]">{t.value}</code>,
							},
							{ key: 'scope', label: 'Mock scope', value: (t) => t.scope },
						]}
						actions={(t) => [
							{
								label: 'Remove placeholder',
								danger: true,
								onClick: () =>
									confirm({
										title: 'Remove placeholder?',
										message:
											'This is not a real API token. Removing it changes demo state only.',
										action: () => service.removeToken(t.id),
									}),
							},
						]}
					/>
					<Modal
						open={tokensOpen}
						onOpenChange={setTokensOpen}
						title="Add API placeholder"
						description="A fixed, invalid string will be shown. This does not generate credentials."
					>
						<FieldsForm
							fields={[
								{ name: 'label', label: 'Label', required: true },
								{
									name: 'scope',
									label: 'Mock scope',
									options: ['Read only', 'Resource operator'],
								},
							]}
							initial={{ label: '', scope: 'Read only' }}
							submit="Add placeholder"
							onSave={(values) => {
								service.addToken(values.label ?? '', values.scope ?? '');
								setTokensOpen(false);
								notify('Invalid demo placeholder added.');
							}}
						/>
					</Modal>
				</>
			) : (
				<div className="max-w-3xl space-y-5">
					{tab === 'general' && (
						<Card>
							<FieldsForm
								title="General preferences"
								fields={[
									{ name: 'appName', label: 'Application name', required: true },
									{
										name: 'language',
										label: 'Language / date locale',
										options: ['English', 'Deutsch'],
										hint: 'Changes the formatting locale. Interface copy remains English.',
									},
									{
										name: 'dateFormat',
										label: 'Date format',
										options: ['DD MMM YYYY', 'YYYY-MM-DD'],
									},
									{
										name: 'timeFormat',
										label: 'Time format',
										options: ['24 hour', '12 hour'],
									},
								]}
								initial={{
									appName: settings.appName,
									language: settings.language,
									dateFormat: settings.dateFormat,
									timeFormat: settings.timeFormat,
								}}
								onSave={(values) => service.saveSettings(values)}
							/>
						</Card>
					)}
					{tab === 'appearance' && (
						<Card title="Appearance">
							<div className="flex justify-between items-center border-b pb-5 mb-5">
								<div>
									<h3 className="text-sm">Theme</h3>
									<p className="text-xs text-muted-foreground mt-1">
										Switch between light and dark. Saved on this device.
									</p>
								</div>
								<ThemeToggle />
							</div>
							<FieldsForm
								title="Navigation"
								fields={[
									{
										name: 'sidebar',
										label: 'Sidebar preference',
										options: ['Expanded', 'Collapsed'],
									},
								]}
								initial={{ sidebar: settings.collapsed ? 'Collapsed' : 'Expanded' }}
								onSave={(values) => {
									const collapsed = values.sidebar === 'Collapsed';
									service.saveSettings({ collapsed });
									try {
										localStorage.setItem(
											'ferrix-sidebar',
											collapsed ? 'collapsed' : 'expanded',
										);
									} catch {
										/* Optional storage. */
									}
								}}
							/>
						</Card>
					)}
					{tab === 'account' && (
						<>
							<Card>
								<FieldsForm
									title="Profile"
									fields={[
										{ name: 'name', label: 'Display name', required: true },
										{
											name: 'email',
											label: 'Demo email address',
											type: 'email',
											required: true,
										},
									]}
									initial={{ name: settings.name, email: settings.email }}
									onSave={(values) => service.saveSettings(values)}
								/>
							</Card>
							<Card>
								<FieldsForm
									key={passwordKey}
									title="Password change preview"
									description="Use the exact mock current password demo-current. No password is stored, sent, or changed."
									fields={[
										{
											name: 'current',
											label: 'Mock current password',
											type: 'password',
											required: true,
											hint: 'Enter demo-current, never your real password.',
										},
										{
											name: 'next',
											label: 'Mock new password',
											type: 'password',
											required: true,
											hint: 'Start with demo- and use at least 12 characters.',
										},
										{
											name: 'confirm',
											label: 'Confirm mock password',
											type: 'password',
											required: true,
										},
									]}
									initial={{ current: '', next: '', confirm: '' }}
									submit="Simulate password change"
									onSave={(values) => {
										if (
											values.current !== 'demo-current' ||
											!values.next?.startsWith('demo-') ||
											values.next.length < 12
										)
											throw new Error(
												'Use demo-current and a new mock value starting with demo- (12+ characters).',
											);
										if (values.next !== values.confirm)
											throw new Error('Mock passwords do not match.');
										setPasswordKey(passwordKey + 1);
										notify(
											'Password change simulated. No credential was created or stored.',
										);
									}}
								/>
							</Card>
						</>
					)}
					{tab === 'advanced' && (
						<Card>
							<FieldsForm
								title="Advanced preferences"
								fields={[
									{
										name: 'logRetention',
										label: 'Demo log retention (days)',
										type: 'number',
										min: 1,
										required: true,
									},
									{
										name: 'telemetry',
										label: 'Usage telemetry preview',
										options: ['Disabled', 'Enabled (mock only)'],
										hint: 'This does not enable tracking or send data.',
									},
								]}
								initial={{
									logRetention: settings.logRetention,
									telemetry: settings.telemetry
										? 'Enabled (mock only)'
										: 'Disabled',
								}}
								onSave={(values) => {
									if (Number(values.logRetention) < 1)
										throw new Error('Retention must be at least one day.');
									service.saveSettings({
										logRetention: values.logRetention,
										telemetry: values.telemetry !== 'Disabled',
									});
								}}
							/>
							<DemoNote>
								Ferrix UI prototype. Resources reset on refresh. Only theme and
								sidebar preferences persist locally. No Docker, SSH, database,
								backup, CrowdSec, or authentication operations are implemented.
							</DemoNote>
							<Button
								variant="outline"
								disabled
								title="Export requires a real backend, which is outside this prototype."
							>
								Export real server configuration (unavailable)
							</Button>
							<p className="text-xs text-muted-foreground mt-2">
								Requires future backend integration.
							</p>
						</Card>
					)}
				</div>
			)}
			<DemoNote>Account, role, and token screens are interface previews only.</DemoNote>
		</>
	);
}
