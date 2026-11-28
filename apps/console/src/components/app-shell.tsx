import { useQuery } from '@tanstack/react-query';
import { Link, useMatches, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import {
	Activity,
	Archive,
	Bell,
	Box,
	Database,
	Globe,
	LayoutDashboard,
	Search,
	Server,
	Settings,
	Shield,
	SlidersHorizontal,
	Terminal,
} from '@/components/ui/icons';
import { InputGroup, InputGroupInput } from '@/components/ui/input-group';
import { useSecurityNotifications } from '@/features/security-notifications';
import { authClient } from '@/lib/auth-client';
import { getPreferences } from '@/lib/infrastructure.functions';
import { useRuntime } from '@/lib/live-context';
import { useMock } from '@/lib/mock/context';
import { unwrap } from '@/lib/providers';
import { BrandLogo } from './brand-logo';
import { Actions, Empty, Modal, NavLink } from './shared/ui';
import { ThemeToggle } from './theme-toggle';
import { Avatar, AvatarFallback } from './ui/avatar';
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from './ui/breadcrumb';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Separator } from './ui/separator';
import {
	Sidebar,
	SidebarInset,
	SidebarMenuButton,
	SidebarProvider,
	SidebarSheet,
	SidebarTrigger,
} from './ui/sidebar';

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
const navigationGroups = [
	{ label: 'Hosting', items: navigation.slice(0, 5) },
	{ label: 'Server management', items: navigation.slice(5, 9) },
	{ label: 'Administration', items: navigation.slice(9) },
];

export function AppShell({ children }: { children: ReactNode }) {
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
	const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? '/' });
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
				<div data-slot="sidebar-header" className="flex shrink-0 flex-col gap-1 px-2 py-3">
					<Link
						to="/"
						onClick={() => setMobile(false)}
						className={
							compact
								? 'flex h-12 items-center justify-center rounded-md'
								: 'flex h-12 items-center rounded-md px-2'
						}
						aria-label="SysCraft home"
					>
						<BrandLogo compact={compact} />
					</Link>
					{!compact && instanceName && instanceName !== 'SysCraft' && (
						<p className="px-2 text-xs text-muted-foreground wrap-anywhere">
							{instanceName}
						</p>
					)}
				</div>
				<nav
					data-slot="sidebar-content"
					aria-label="Main navigation"
					className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3"
				>
					{navigationGroups.map((group) => (
						<div key={group.label} data-slot="sidebar-group">
							<p
								className={
									compact
										? 'sr-only'
										: 'px-2 py-2 text-xs font-medium text-muted-foreground'
								}
							>
								{group.label}
							</p>
							<ul data-slot="sidebar-menu" className="flex flex-col gap-1">
								{group.items.map((item) => {
									const current = pathname === item.href;
									const active =
										current ||
										(item.href !== '/' && pathname.startsWith(`${item.href}/`));
									return (
										<li key={item.href} data-slot="sidebar-menu-item">
											<SidebarMenuButton
												asChild
												isActive={active}
												className={compact ? 'justify-center' : undefined}
											>
												<Link
													to={item.href as '/'}
													onClick={() => setMobile(false)}
													aria-current={current ? 'page' : undefined}
													activeProps={{
														'aria-current': current
															? 'page'
															: undefined,
													}}
													title={compact ? item.label : undefined}
												>
													<item.icon size={17} />
													<span
														className={compact ? 'sr-only' : 'truncate'}
													>
														{item.label}
													</span>
													{!compact &&
														item.href === '/notifications' &&
														unread > 0 && (
															<span className="ml-auto rounded-sm border bg-card px-1.5 text-xs">
																{unread}
															</span>
														)}
												</Link>
											</SidebarMenuButton>
										</li>
									);
								})}
							</ul>
						</div>
					))}
				</nav>
			</>
		);
	}
	const segments = pathname.split('/').filter(Boolean);
	const crumbs = segments.length
		? segments.map((segment, index) => ({
				href: `/${segments.slice(0, index + 1).join('/')}`,
				label:
					service.get(segment)?.name ??
					(segment === 'php' ? 'PHP versions' : segment.replaceAll('-', ' ')),
			}))
		: [{ href: '/', label: 'Overview' }];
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
		<SidebarProvider collapsed={collapsed}>
			<a
				className="fixed -top-[100px] left-3 z-110 bg-card p-3 focus:top-3"
				href="#main-content"
			>
				Skip to content
			</a>
			<Sidebar collapsed={collapsed}>{sidebar(collapsed)}</Sidebar>
			<SidebarInset>
				<header className="flex h-15 items-center justify-between gap-3 border-b bg-card px-4 md:h-16 md:px-6 min-[68.8125rem]:px-8">
					<div className="flex min-w-0 items-center gap-2">
						<SidebarTrigger
							collapsed={collapsed}
							onClick={() => collapse(!collapsed)}
						/>
						<SidebarSheet open={mobile} onOpenChange={setMobile}>
							{sidebar(false)}
						</SidebarSheet>
						<Separator orientation="vertical" className="h-4" />
						<Breadcrumb className="min-w-0">
							<BreadcrumbList>
								<BreadcrumbItem className="hidden shrink-0 md:block">
									<NavLink href="/">Home</NavLink>
								</BreadcrumbItem>
								{crumbs.map((crumb, index) => {
									const last = index === crumbs.length - 1;
									return (
										<BreadcrumbStep
											key={crumb.href}
											href={crumb.href}
											label={crumb.label}
											last={last}
										/>
									);
								})}
							</BreadcrumbList>
						</Breadcrumb>
					</div>
					<div className="flex shrink-0 items-center gap-2 md:max-[68.8125rem]:gap-1 [&>button]:shadow-none [&>button:has([data-slot=avatar])]:border-0 [&>button:has([data-slot=avatar])]:bg-transparent [&>button:has([data-slot=avatar])]:p-0">
						<Button
							variant="outline"
							className="gap-2 bg-background px-2 text-[13px] text-muted-foreground min-[68.8125rem]:mr-2 min-[68.8125rem]:px-3 max-[68.8125rem]:[&>span]:hidden max-[68.8125rem]:[&>kbd]:hidden"
							onClick={() => setSearch(true)}
							aria-label="Open global search"
						>
							<Search size={15} />
							<span>Search anything…</span>
							<kbd className="ml-3.5 rounded-[3px] border px-1 py-0.5 text-xs tracking-normal">
								⌘ K
							</kbd>
						</Button>
						<ThemeToggle />
						{!live && (
							<Popover open={notes} onOpenChange={setNotes}>
								<PopoverTrigger asChild>
									<Button
										variant="outline"
										size="icon"
										aria-label={`Notifications, ${unread} unread`}
										className="relative"
									>
										<Bell size={16} />
										{unread > 0 && (
											<span className="absolute top-1.5 right-1.5 size-1.25 rounded-full bg-chart-1" />
										)}
									</Button>
								</PopoverTrigger>
								<PopoverContent
									aria-label="Notifications"
									data-slot="notification-popover"
									className="z-70 w-[min(370px,calc(100vw-24px))] rounded-lg border bg-popover text-popover-foreground shadow-soft"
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
											className="flex items-baseline gap-3 px-[18px] py-[15px] hover:bg-muted"
										>
											<span
												className={`inline-block size-1.25 shrink-0 rounded-full ${note.read ? 'bg-muted-foreground' : 'bg-chart-1'}`}
											/>
											<div>
												<p className="text-sm font-medium">{note.title}</p>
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
								</PopoverContent>
							</Popover>
						)}
						<Actions
							label="Open user menu"
							trigger={
								<Avatar>
									<AvatarFallback>
										{(live
											? (user?.name ?? 'Administrator')
											: state.settings.name
										)
											.split(' ')
											.map((n) => n[0])
											.join('')
											.slice(0, 2)}
									</AvatarFallback>
								</Avatar>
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
				<main
					id="main-content"
					className="mx-auto w-full max-w-[1540px] flex-1 px-4 py-6 md:px-6 md:pt-7 md:pb-10 min-[68.8125rem]:px-8"
				>
					<div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:gap-6 [&>*]:my-0 [&>*]:min-w-0 [&>[data-slot=button]]:justify-self-start">
						{children}
					</div>
				</main>
				<footer className="flex flex-wrap justify-between gap-3 border-t px-4 py-3.5 text-xs text-muted-foreground md:px-6 md:py-4 min-[68.8125rem]:px-8">
					<span>SysCraft · Your systems. Your freedom.</span>
					<span>Infrastructure management</span>
				</footer>
			</SidebarInset>
			<Modal
				open={search}
				onOpenChange={setSearch}
				title="Search workspace"
				description="Find a page or resource. Keyboard shortcut: Command or Control + K."
			>
				<InputGroup className="w-full mb-4">
					<Search size={17} />
					<InputGroupInput
						autoFocus
						aria-label="Search all pages and resources"
						placeholder="Search websites, servers, settings…"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</InputGroup>
				<div className="max-h-[350px] overflow-auto [&>a]:flex [&>a]:items-center [&>a]:gap-3 [&>a]:rounded-md [&>a]:p-3 [&>a]:text-[13px] [&>a:hover]:bg-muted">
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
		</SidebarProvider>
	);
}

function BreadcrumbStep({ href, label, last }: { href: string; label: string; last: boolean }) {
	return (
		<>
			<BreadcrumbSeparator className={last ? 'hidden md:block' : 'hidden xl:block'} />
			<BreadcrumbItem className={last ? 'capitalize' : 'hidden truncate capitalize xl:block'}>
				{last ? (
					<BreadcrumbPage>{label}</BreadcrumbPage>
				) : (
					<NavLink href={href}>{label}</NavLink>
				)}
			</BreadcrumbItem>
		</>
	);
}
