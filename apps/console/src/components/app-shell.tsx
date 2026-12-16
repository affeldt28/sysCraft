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
	RefreshCw,
	Search,
	Server,
	Settings,
	Shield,
	SlidersHorizontal,
} from '@/components/ui/icons';
import { InputGroup, InputGroupInput } from '@/components/ui/input-group';
import { useSecurityNotifications } from '@/features/security-notifications';
import { authClient } from '@/lib/auth-client';
import { getPreferences } from '@/lib/infrastructure.functions';
import type { RuntimeUser } from '@/lib/live-context';
import { useRuntime } from '@/lib/live-context';
import { getNotifications } from '@/lib/notifications.functions';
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
import { Separator } from './ui/separator';
import {
	Sidebar,
	SidebarInset,
	SidebarMenuButton,
	SidebarProvider,
	SidebarSheet,
	SidebarTrigger,
} from './ui/sidebar';

function hasPerm(user: RuntimeUser | null | undefined, perm: string) {
	if (!user) return false;
	if (user.isAdmin) return true;
	return user.permissions?.includes(perm as never) ?? false;
}

function canSeeNavigationItem(href: string, user: RuntimeUser | null | undefined) {
	if (!user || user.isAdmin) return true;
	switch (href) {
		case '/':
		case '/settings':
			return true;
		case '/projects':
			return hasPerm(user, 'projects.read') || Boolean(user.hasAnyProjectAccess);
		case '/websites':
			return hasPerm(user, 'websites.read') || Boolean(user.hasAnyWebsiteAccess);
		case '/maintenance':
			return hasPerm(user, 'websites.maintenance') || Boolean(user.hasAnyWebsiteAccess);
		case '/php':
			return hasPerm(user, 'infrastructure.manage') || hasPerm(user, 'settings.manage');
		case '/databases':
			return hasPerm(user, 'databases.read') || hasPerm(user, 'databases.manage');
		case '/backups':
			return hasPerm(user, 'backups.read') || hasPerm(user, 'backups.manage');
		case '/containers':
		case '/servers':
		case '/proxy':
		case '/security':
		case '/activity':
		case '/notifications':
			return hasPerm(user, 'infrastructure.read');
		case '/settings/users':
			return hasPerm(user, 'users.manage');
		default:
			return true;
	}
}

const navigationGroups = [
	{
		label: 'Hosting',
		items: [
			{ label: 'Overview', href: '/', icon: LayoutDashboard },
			{ label: 'Projects', href: '/projects', icon: Box },
			{ label: 'Websites & Domains', href: '/websites', icon: Globe },
			{ label: 'Maintenance', href: '/maintenance', icon: RefreshCw },
			{ label: 'PHP runtimes', href: '/php', icon: Settings },
			{ label: 'Databases', href: '/databases', icon: Database },
			{ label: 'Backups', href: '/backups', icon: Archive },
		],
	},
	{
		label: 'Server management',
		items: [
			{ label: 'Containers', href: '/containers', icon: Box },
			{ label: 'Servers', href: '/servers', icon: Server },
			{ label: 'Reverse proxy', href: '/proxy', icon: SlidersHorizontal },
			{ label: 'Security', href: '/security', icon: Shield },
		],
	},
	{
		label: 'Administration',
		items: [
			{ label: 'Activity', href: '/activity', icon: Activity },
			{ label: 'Notifications', href: '/notifications', icon: Bell },
			{ label: 'Users & Roles', href: '/settings/users', icon: SlidersHorizontal },
			{ label: 'Settings', href: '/settings', icon: Settings },
		],
	},
];

export function AppShell({ children }: { children: ReactNode }) {
	const { user } = useRuntime();
	const canPollInfrastructure = Boolean(user?.isAdmin || hasPerm(user, 'infrastructure.read'));
	const visibleGroups = navigationGroups
		.map((group) => ({
			...group,
			items: group.items.filter((item) => canSeeNavigationItem(item.href, user)),
		}))
		.filter((group) => group.items.length > 0);
	const navigation = visibleGroups.flatMap((group) => group.items);
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
		staleTime: 60000,
	});
	const navigate = useNavigate();
	const instanceName = preferences.data?.appName;
	const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? '/' });
	const [mobile, setMobile] = useState(false);
	const [search, setSearch] = useState(false);
	const [query, setQuery] = useState('');
	const [collapsed, setCollapsed] = useState(false);
	const securityNotifications = useSecurityNotifications(canPollInfrastructure);
	const systemNotifications = useQuery({
		queryKey: ['system-notifications'],
		enabled: canPollInfrastructure,
		queryFn: async () => unwrap(await getNotifications()),
		staleTime: 30000,
	});
	const unread =
		(securityNotifications.query.data ?? []).filter((note) => !note.read).length +
		(systemNotifications.data ?? []).filter((note) => !note.read).length;
	useEffect(() => {
		try {
			const stored = localStorage.getItem('syscraft-sidebar');
			if (stored === 'collapsed') setCollapsed(true);
		} catch {
			/* Browser storage is optional. */
		}
	}, []);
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
		setCollapsed(value);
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
					{visibleGroups.map((group) => (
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
				label: segment.replaceAll('-', ' '),
			}))
		: [{ href: '/', label: 'Overview' }];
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
							<span>Search pages…</span>
							<kbd className="ml-3.5 rounded-[3px] border px-1 py-0.5 text-xs tracking-normal">
								⌘ K
							</kbd>
						</Button>
						<ThemeToggle />
						<Actions
							label="Open user menu"
							trigger={
								<Avatar>
									<AvatarFallback>
										{(user?.name ?? 'Administrator')
											.split(' ')
											.map((n) => n[0])
											.join('')
											.slice(0, 2)}
									</AvatarFallback>
								</Avatar>
							}
							items={[
								{
									label: 'Sign out',
									onClick: () => {
										void authClient
											.signOut()
											.then(() => window.location.assign('/login'));
									},
								},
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
				description="Find a page. Keyboard shortcut: Command or Control + K."
			>
				<InputGroup className="w-full mb-4">
					<Search size={17} />
					<InputGroupInput
						autoFocus
						aria-label="Search pages"
						placeholder="Search pages…"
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
					{sectionResults.length === 0 && <Empty />}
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
