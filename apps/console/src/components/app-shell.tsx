import { useQuery } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Dialog, Popover } from 'radix-ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
	Activity,
	Archive,
	Bell,
	Box,
	ChevronRight,
	Database,
	Globe,
	LayoutDashboard,
	Menu,
	PanelLeftClose,
	PanelLeftOpen,
	Search,
	Server,
	Settings,
	Shield,
	SlidersHorizontal,
	Terminal,
	User,
	X,
} from '@/components/ui/icons';
import { useSecurityNotifications } from '@/features/security-notifications';
import { authClient } from '@/lib/auth-client';
import { getPreferences } from '@/lib/infrastructure.functions';
import { useRuntime } from '@/lib/live-context';
import { useMock } from '@/lib/mock/context';
import { unwrap } from '@/lib/providers';
import { BrandLogo } from './brand-logo';
import { Actions, Empty, Modal, NavLink } from './shared/ui';
import { ThemeToggle } from './theme-toggle';
import { Button } from './ui/button';

const navigation = [
	{ label: 'Overview', href: '/', icon: LayoutDashboard },
	{ label: 'Websites & Domains', href: '/websites', icon: Globe },
	{ label: 'Databases', href: '/databases', icon: Database },
	{ label: 'PHP versions', href: '/php', icon: Terminal },
	{ label: 'Backups', href: '/backups', icon: Archive },
	{ label: 'Containers', href: '/containers', icon: Box },
	{ label: 'Servers', href: '/servers', icon: Server },
	{ label: 'Reverse proxy', href: '/proxy', icon: SlidersHorizontal },
	{ label: 'Security', href: '/security', icon: Shield },
	{ label: 'Activity', href: '/activity', icon: Activity },
	{ label: 'Notifications', href: '/notifications', icon: Bell },
	{ label: 'Settings', href: '/settings', icon: Settings },
];
export function AppShell({ children }: { children: ReactNode }) {
	const navigationTrigger = useRef<HTMLButtonElement>(null);
	const { state, service } = useMock();
	const { mode, user } = useRuntime();
	const live = mode === 'live';
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
		enabled: live,
		staleTime: 60000,
	});
	const navigate = useNavigate();
	const instanceName = live ? preferences.data?.appName : state.settings.appName;
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	const [mobile, setMobile] = useState(false);
	const [search, setSearch] = useState(false);
	const [query, setQuery] = useState('');
	const [notes, setNotes] = useState(false);
	const collapsed = state.settings.collapsed;
	const securityNotifications = useSecurityNotifications(live);
	const notifications = live
		? (securityNotifications.query.data ?? []).map((note) => ({
				...note,
				href: '/security/servers',
			}))
		: state.notifications;
	const markRead = (id?: string) => {
		if (live) securityNotifications.read.mutate(id);
		else service.markRead(id);
	};
	const unread = notifications.filter((note) => !note.read).length;
	useEffect(() => {
		try {
			const stored = localStorage.getItem('syscraft-sidebar');
			if (stored === 'collapsed') service.saveSettings({ collapsed: true });
		} catch {
			/* Browser storage is optional. */
		}
	}, [service]);
	useEffect(() => {
		function shortcut(event: KeyboardEvent) {
			if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
				event.preventDefault();
				setSearch((open) => !open);
			}
		}
		document.addEventListener('keydown', shortcut);
		return () => document.removeEventListener('keydown', shortcut);
	}, []);
	function collapse(value: boolean) {
		service.saveSettings({ collapsed: value });
		try {
			localStorage.setItem('syscraft-sidebar', value ? 'collapsed' : 'expanded');
		} catch {
			/* Browser storage is optional. */
		}
	}
	function sidebar(compact: boolean) {
		return (
			<>
				<NavLink href="/" onClick={() => setMobile(false)} className="brand">
					<BrandLogo compact={compact} />
				</NavLink>
				{!compact && instanceName && !['SysCraft', 'SysCraft'].includes(instanceName) && (
					<p className="brand-context">{instanceName}</p>
				)}
				<div className="workspace-switcher">
					{compact ? (
						<Server size={17} />
					) : (
						<>
							<span className="workspace-avatar">S</span>
							<div>
								<p>Hosting control panel</p>
								<span>Administrator view</span>
							</div>
							<SlidersHorizontal size={13} />
						</>
					)}
				</div>
				<p className="nav-caption">{compact ? '···' : 'HOSTING'}</p>
				<nav aria-label="Main navigation">
					{navigation.map((item, index) => (
						<div key={item.href}>
							{(index === 5 || index === 9) && (
								<>
									<div className="nav-divider" />
									{!compact && (
										<p className="nav-caption">
											{index === 5 ? 'SERVER MANAGEMENT' : 'ADMINISTRATION'}
										</p>
									)}
								</>
							)}
							<NavLink
								href={item.href}
								onClick={() => setMobile(false)}
								className={`nav-link ${item.href === '/' ? (pathname === '/' ? 'active' : '') : pathname.startsWith(item.href) ? 'active' : ''}`}
							>
								<span title={compact ? item.label : undefined}>
									<item.icon size={17} />
								</span>
								{compact ? (
									<span className="sr-only">{item.label}</span>
								) : (
									<>
										<span>{item.label}</span>
										{item.href === '/notifications' && unread > 0 && (
											<span className="nav-count">{unread}</span>
										)}
									</>
								)}
							</NavLink>
						</div>
					))}
				</nav>
				<div className="sidebar-bottom">
					{!compact && (
						<div className="flex gap-2 items-center text-xs">
							<span className="status-dot bg-emerald-500" />
							Hosting workspace
						</div>
					)}
					<Button
						variant="outline"
						size="icon"
						onClick={() => collapse(!collapsed)}
						aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
					>
						{collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
					</Button>
				</div>
			</>
		);
	}
	const segments = pathname.split('/').filter(Boolean);
	const results = (live ? [] : state.resources)
		.filter((r) =>
			`${r.name} ${r.kind} ${Object.values(r.config).join(' ')}`
				.toLowerCase()
				.includes(query.toLowerCase()),
		)
		.slice(0, 8);
	const sectionResults = navigation.filter((n) =>
		n.label.toLowerCase().includes(query.toLowerCase()),
	);
	return (
		<div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
			<a className="skip-link" href="#main-content">
				Skip to content
			</a>
			<aside className="desktop-sidebar">{sidebar(collapsed)}</aside>
			<Dialog.Root open={mobile} onOpenChange={setMobile}>
				<Dialog.Portal>
					<Dialog.Overlay className="dialog-overlay" />
					<Dialog.Content
						className="mobile-sidebar"
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							navigationTrigger.current?.focus();
						}}
					>
						<Dialog.Title className="sr-only">Navigation</Dialog.Title>
						<Dialog.Description className="sr-only">
							Choose a SysCraft section.
						</Dialog.Description>
						<Dialog.Close className="dialog-close" aria-label="Close navigation">
							<X size={18} />
						</Dialog.Close>
						{sidebar(false)}
					</Dialog.Content>
				</Dialog.Portal>
			</Dialog.Root>
			<div className="app-body">
				<header className="topbar">
					<div className="flex items-center gap-3 min-w-0">
						<Button
							variant="outline"
							size="icon"
							className="md:hidden"
							aria-label="Open navigation"
							ref={navigationTrigger}
							onClick={() => setMobile(true)}
						>
							<Menu size={17} />
						</Button>
						<nav aria-label="Breadcrumb" className="breadcrumbs">
							<NavLink href="/">Home</NavLink>
							{segments.length === 0 ? (
								<>
									<ChevronRight size={12} />
									<span>Overview</span>
								</>
							) : (
								segments.map((segment, index) => (
									<span
										key={segments.slice(0, index + 1).join('/')}
										className="inline-flex items-center gap-2"
									>
										<ChevronRight size={12} />
										<NavLink
											href={`/${segments.slice(0, index + 1).join('/')}`}
										>
											{service.get(segment)?.name ??
												(segment === 'php'
													? 'PHP versions'
													: segment.replaceAll('-', ' '))}
										</NavLink>
									</span>
								))
							)}
						</nav>
					</div>
					<div className="topbar-actions">
						<button
							className="global-search"
							onClick={() => setSearch(true)}
							aria-label="Open global search"
						>
							<Search size={15} />
							<span>Search anything…</span>
							<kbd>⌘ K</kbd>
						</button>
						<ThemeToggle />
						{!live && (
							<Popover.Root open={notes} onOpenChange={setNotes}>
								<Popover.Trigger asChild>
									<Button
										variant="outline"
										size="icon"
										aria-label={`Notifications, ${unread} unread`}
										className="relative"
									>
										<Bell size={16} />
										{unread > 0 && <span className="notification-dot" />}
									</Button>
								</Popover.Trigger>
								<Popover.Portal>
									<Popover.Content
										aria-label="Notifications"
										className="notification-popover"
										align="end"
										sideOffset={10}
									>
										<div className="flex justify-between items-center p-4 border-b">
											<h2>Notifications</h2>
											<button
												className="text-xs text-muted-foreground hover:text-foreground"
												onClick={() => markRead()}
											>
												Mark all read
											</button>
										</div>
										{notifications.slice(0, 4).map((note) => (
											<NavLink
												key={note.id}
												href={note.href}
												onClick={() => {
													markRead(note.id);
													setNotes(false);
												}}
												className="notification-preview"
											>
												<span
													className={`status-dot ${note.read ? 'bg-muted-foreground' : 'bg-chart-1'}`}
												/>
												<div>
													<p className="text-sm font-medium">
														{note.title}
													</p>
													<p className="text-xs text-muted-foreground mt-1">
														{note.message}
													</p>
												</div>
											</NavLink>
										))}
										{notifications.length === 0 && (
											<Empty
												title="You're all caught up"
												description={
													securityNotifications.query.isError && live
														? 'Notifications unavailable.'
														: 'No notifications to show.'
												}
											/>
										)}
										<NavLink
											href="/notifications"
											onClick={() => setNotes(false)}
											className="block text-center p-3 text-xs border-t"
										>
											View all notifications
										</NavLink>
									</Popover.Content>
								</Popover.Portal>
							</Popover.Root>
						)}
						<Actions
							label="Open user menu"
							trigger={
								<span className="user-avatar">
									{(live ? (user?.name ?? 'Administrator') : state.settings.name)
										.split(' ')
										.map((n) => n[0])
										.join('')
										.slice(0, 2)}
								</span>
							}
							items={[
								...(live
									? [
											{
												label: 'Sign out',
												onClick: () => {
													void authClient
														.signOut()
														.then(() =>
															window.location.assign('/login'),
														);
												},
											},
										]
									: []),
								{
									label: 'Profile settings',
									onClick: () => {
										void navigate({ to: '/settings/account' });
									},
								},
								{
									label: 'Workspace preferences',
									onClick: () => {
										void navigate({ to: '/settings/appearance' });
									},
								},
							]}
						/>
					</div>
				</header>
				<main id="main-content" className="main-content">
					<div className="page-content">{children}</div>
				</main>
				<footer className="app-footer">
					<span>SysCraft · Your systems. Your freedom.</span>
					<span>Infrastructure management</span>
				</footer>
			</div>
			<Modal
				open={search}
				onOpenChange={setSearch}
				title="Search workspace"
				description="Find a page or resource. Keyboard shortcut: Command or Control + K."
			>
				<div className="search-input w-full mb-4">
					<Search size={17} />
					<input
						autoFocus
						aria-label="Search all pages and resources"
						placeholder="Search websites, servers, settings…"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>
				<div className="search-results">
					{sectionResults.map((item) => (
						<NavLink key={item.href} href={item.href} onClick={() => setSearch(false)}>
							<item.icon size={16} />
							<span>{item.label}</span>
							<span className="ml-auto text-xs text-muted-foreground">Page</span>
						</NavLink>
					))}
					{results.map((resource) => (
						<NavLink
							key={resource.id}
							href={`/${resource.kind}/${resource.id}`}
							onClick={() => setSearch(false)}
						>
							<Server size={16} />
							<span>{resource.name}</span>
							<span className="ml-auto text-xs text-muted-foreground capitalize">
								{resource.kind}
							</span>
						</NavLink>
					))}
					{results.length === 0 && sectionResults.length === 0 && <Empty />}
				</div>
			</Modal>
		</div>
	);
}
