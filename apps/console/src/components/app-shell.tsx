import { useQuery } from '@tanstack/react-query';
import { Link, useMatches, useNavigate } from '@tanstack/react-router';
import { type ComponentType, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
	Activity,
	Archive,
	Bell,
	Box,
	Database,
	Globe,
	Inbox,
	LayoutDashboard,
	RefreshCw,
	Search,
	Server,
	Settings,
	Shield,
	SlidersHorizontal,
	Terminal,
	User,
} from '@/components/ui/icons';
import { InputGroup, InputGroupInput } from '@/components/ui/input-group';
import { useSecurityNotifications } from '@/features/security-notifications';
import { authClient } from '@/lib/auth-client';
import { getPreferences } from '@/lib/infrastructure.functions';
import type { RuntimeUser } from '@/lib/live-context';
import { useRuntime } from '@/lib/live-context';
import { getNotifications } from '@/lib/notifications.functions';
import { unwrap } from '@/lib/providers';
import { cn } from '@/lib/utils';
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

type NavIcon = ComponentType<{ size?: number; className?: string }>;

interface NavEntry {
	label: string;
	href: string;
	icon: NavIcon;
	group?: string;
}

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
		case '/settings/general':
		case '/settings/account':
		case '/settings/appearance':
		case '/settings/api':
		case '/settings/advanced':
		case '/settings/about':
		case '/settings/credits':
			return true;
		case '/projects':
		case '/projects/new':
			return hasPerm(user, 'projects.read') || Boolean(user.hasAnyProjectAccess);
		case '/websites':
		case '/websites/new':
			return (
				hasPerm(user, 'websites.read') ||
				hasPerm(user, 'websites.create') ||
				Boolean(user.hasAnyWebsiteAccess)
			);
		case '/maintenance':
		case '/maintenance/schedules':
			return hasPerm(user, 'websites.maintenance') || Boolean(user.hasAnyWebsiteAccess);
		case '/php':
			return hasPerm(user, 'infrastructure.manage') || hasPerm(user, 'settings.manage');
		case '/databases':
		case '/databases/new':
		case '/databases/instances':
			return hasPerm(user, 'databases.read') || hasPerm(user, 'databases.manage');
		case '/backups':
		case '/backups/schedules':
		case '/backups/storage':
			return hasPerm(user, 'backups.read') || hasPerm(user, 'backups.manage');
		case '/containers':
		case '/containers/new':
		case '/containers/images':
		case '/containers/networks':
		case '/containers/volumes':
		case '/servers':
		case '/servers/new':
		case '/proxy':
		case '/security':
		case '/security/alerts':
		case '/security/policies':
		case '/activity':
		case '/notifications':
			return hasPerm(user, 'infrastructure.read');
		case '/settings/users':
			return hasPerm(user, 'users.manage');
		default:
			return true;
	}
}

const navigationGroups: Array<{ label: string; items: NavEntry[] }> = [
	{
		label: 'Hosting',
		items: [
			{ label: 'Overview', href: '/', icon: LayoutDashboard },
			{ label: 'Projects', href: '/projects', icon: Inbox },
			{ label: 'Websites & Domains', href: '/websites', icon: Globe },
			{ label: 'Maintenance', href: '/maintenance', icon: RefreshCw },
			{ label: 'PHP runtimes', href: '/php', icon: Terminal },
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
			{ label: 'Users & Roles', href: '/settings/users', icon: User },
			{ label: 'Settings', href: '/settings', icon: Settings },
		],
	},
];

const secondarySearchEntries: NavEntry[] = [
	{ label: 'Add website', href: '/websites/new', icon: Globe, group: 'Action' },
	{ label: 'Register server', href: '/servers/new', icon: Server, group: 'Action' },
	{ label: 'Deploy container', href: '/containers/new', icon: Box, group: 'Action' },
	{ label: 'Container images', href: '/containers/images', icon: Box, group: 'Containers' },
	{ label: 'Container networks', href: '/containers/networks', icon: Box, group: 'Containers' },
	{ label: 'Container volumes', href: '/containers/volumes', icon: Box, group: 'Containers' },
	{ label: 'Create database', href: '/databases/new', icon: Database, group: 'Action' },
	{
		label: 'Database instances',
		href: '/databases/instances',
		icon: Database,
		group: 'Databases',
	},
	{ label: 'Backup schedules', href: '/backups/schedules', icon: Archive, group: 'Backups' },
	{ label: 'Backup storage', href: '/backups/storage', icon: Archive, group: 'Backups' },
	{
		label: 'Maintenance schedules',
		href: '/maintenance/schedules',
		icon: RefreshCw,
		group: 'Maintenance',
	},
	{ label: 'Security alerts', href: '/security/alerts', icon: Shield, group: 'Security' },
	{ label: 'Security policies', href: '/security/policies', icon: Shield, group: 'Security' },
	{ label: 'Account settings', href: '/settings/account', icon: User, group: 'Settings' },
	{
		label: 'Appearance & themes',
		href: '/settings/appearance',
		icon: Settings,
		group: 'Settings',
	},
	{ label: 'API & integrations', href: '/settings/api', icon: Settings, group: 'Settings' },
	{ label: 'Advanced settings', href: '/settings/advanced', icon: Settings, group: 'Settings' },
	{ label: 'About SysCraft', href: '/settings/about', icon: Settings, group: 'Settings' },
	{ label: 'Credits & AI Models', href: '/settings/credits', icon: Settings, group: 'Settings' },
];

const SEGMENT_LABELS: Record<string, string> = {
	php: 'PHP runtimes',
	api: 'API & integrations',
	proxy: 'Reverse proxy',
	users: 'Users & Roles',
	wordpress: 'WordPress',
	nginx: 'Nginx',
	'github-static': 'GitHub static',
	'github-compose': 'GitHub compose',
	deployments: 'Deployments',
	environments: 'Environments',
	staging: 'Staging',
	appsec: 'AppSec',
	allowlists: 'Allowlists',
	credits: 'Credits & AI',
	new: 'New',
	settings: 'Settings',
	websites: 'Websites',
	containers: 'Containers',
	databases: 'Databases',
	backups: 'Backups',
	maintenance: 'Maintenance',
	security: 'Security',
	projects: 'Projects',
	servers: 'Servers',
	activity: 'Activity',
	notifications: 'Notifications',
	general: 'General',
	account: 'Account',
	appearance: 'Appearance',
	advanced: 'Advanced',
	about: 'About',
	schedules: 'Schedules',
	history: 'History',
	storage: 'Storage',
	instances: 'Instances',
	images: 'Images',
	networks: 'Networks',
	volumes: 'Volumes',
	logs: 'Logs',
	metrics: 'Metrics',
	services: 'Services',
	domains: 'Domains',
	files: 'Files',
	clone: 'Clone',
	alerts: 'Alerts',
	decisions: 'Decisions',
	policies: 'Policies',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_RE = /^[0-9a-f]{12,64}$/i;

function formatBreadcrumbSegment(segment: string): { label: string; isId: boolean } {
	const mapped = SEGMENT_LABELS[segment.toLowerCase()];
	if (mapped) return { label: mapped, isId: false };
	if (UUID_RE.test(segment) || HEX_ID_RE.test(segment)) {
		return { label: segment.slice(0, 8), isId: true };
	}
	return { label: segment.replaceAll('-', ' '), isId: false };
}

export function resolveActiveNavHref(pathname: string, items: ReadonlyArray<{ href: string }>) {
	let best: string | null = null;
	for (const item of items) {
		const matches =
			item.href === '/'
				? pathname === '/'
				: pathname === item.href || pathname.startsWith(`${item.href}/`);
		if (!matches) continue;
		if (!best || item.href.length > best.length) best = item.href;
	}
	return best;
}

export function AppShell({ children }: { children: ReactNode }) {
	const { user } = useRuntime();
	const canPollInfrastructure = Boolean(user?.isAdmin || hasPerm(user, 'infrastructure.read'));
	const visibleGroups = navigationGroups
		.map((group) => ({
			...group,
			items: group.items.filter((item) => canSeeNavigationItem(item.href, user)),
		}))
		.filter((group) => group.items.length > 0);
	const navigation = visibleGroups.flatMap((group) =>
		group.items.map((item) => ({ ...item, group: group.label })),
	);
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
		staleTime: 60000,
	});
	const navigate = useNavigate();
	const instanceName = preferences.data?.appName;
	const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? '/' });
	const activeNavHref = resolveActiveNavHref(pathname, navigation);
	const [mobile, setMobile] = useState(false);
	const [search, setSearch] = useState(false);
	const [query, setQuery] = useState('');
	const [activeSearchIndex, setActiveSearchIndex] = useState(0);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const searchReturnFocusRef = useRef<HTMLElement | null>(null);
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

	const searchableItems = useMemo(() => {
		const seen = new Set(navigation.map((item) => item.href));
		const combined: NavEntry[] = [...navigation];
		for (const item of secondarySearchEntries) {
			if (!seen.has(item.href) && canSeeNavigationItem(item.href, user)) {
				seen.add(item.href);
				combined.push(item);
			}
		}
		return combined;
	}, [navigation, user]);

	const normalizedQuery = query.trim().toLowerCase();
	const sectionResults = useMemo(
		() =>
			normalizedQuery
				? searchableItems.filter(
						(n) =>
							n.label.toLowerCase().includes(normalizedQuery) ||
							(n.group ?? '').toLowerCase().includes(normalizedQuery) ||
							n.href.toLowerCase().includes(normalizedQuery),
					)
				: navigation,
		[normalizedQuery, searchableItems, navigation],
	);

	function openSearch() {
		searchReturnFocusRef.current =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setActiveSearchIndex(0);
		setSearch(true);
	}

	function closeSearch() {
		setSearch(false);
		setQuery('');
		setActiveSearchIndex(0);
	}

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
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				setSearch((open) => {
					if (open) {
						setQuery('');
						setActiveSearchIndex(0);
						return false;
					}
					searchReturnFocusRef.current =
						document.activeElement instanceof HTMLElement
							? document.activeElement
							: null;
					setActiveSearchIndex(0);
					return true;
				});
			}
		}
		document.addEventListener('keydown', shortcut);
		return () => document.removeEventListener('keydown', shortcut);
	}, []);
	useEffect(() => {
		if (!search) return;
		const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [search]);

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
						activeOptions={{ exact: true }}
						activeProps={{ 'aria-current': undefined }}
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
									const isActive = item.href === activeNavHref;
									const isNotifWithUnread =
										item.href === '/notifications' && unread > 0;
									return (
										<li key={item.href} data-slot="sidebar-menu-item">
											<SidebarMenuButton
												asChild
												isActive={isActive}
												className={cn(
													compact ? 'justify-center' : undefined,
													'relative',
												)}
											>
												<Link
													to={item.href as '/'}
													activeOptions={{ exact: true }}
													onClick={() => setMobile(false)}
													aria-current={isActive ? 'page' : undefined}
													activeProps={{
														'aria-current': isActive
															? 'page'
															: undefined,
													}}
													title={
														compact
															? isNotifWithUnread
																? `${item.label} (${unread} unread)`
																: item.label
															: undefined
													}
												>
													<span className="relative inline-flex shrink-0">
														<item.icon size={17} />
														{compact && isNotifWithUnread && (
															<span
																aria-hidden="true"
																className="bg-primary ring-sidebar absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2"
															/>
														)}
													</span>
													<span
														className={compact ? 'sr-only' : 'truncate'}
													>
														{item.label}
													</span>
													{isNotifWithUnread && (
														<span
															className={
																compact
																	? 'sr-only'
																	: 'ml-auto rounded-sm border bg-card px-1.5 text-xs tabular-nums'
															}
														>
															{compact
																? `${unread} unread notifications`
																: unread}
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
	const crumbs = segments.map((segment, index) => ({
		href: `/${segments.slice(0, index + 1).join('/')}`,
		...formatBreadcrumbSegment(segment),
	}));
	const safeActiveSearchIndex =
		sectionResults.length === 0 ? -1 : Math.min(activeSearchIndex, sectionResults.length - 1);
	const userName = user?.name ?? 'Administrator';
	const initials = userName
		.split(' ')
		.filter(Boolean)
		.map((n) => n[0])
		.join('')
		.slice(0, 2)
		.toUpperCase();

	return (
		<SidebarProvider collapsed={collapsed}>
			<a className="fixed -top-25 left-3 z-110 bg-card p-3 focus:top-3" href="#main-content">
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
								{crumbs.length === 0 ? (
									<BreadcrumbItem>
										<BreadcrumbPage>Overview</BreadcrumbPage>
									</BreadcrumbItem>
								) : (
									<>
										<BreadcrumbItem className="hidden shrink-0 md:block">
											<NavLink
												href="/"
												activeOptions={{ exact: true }}
												activeProps={{ 'aria-current': undefined }}
											>
												Home
											</NavLink>
										</BreadcrumbItem>
										{crumbs.map((crumb, index) => (
											<BreadcrumbStep
												key={crumb.href}
												href={crumb.href}
												label={crumb.label}
												isId={crumb.isId}
												last={index === crumbs.length - 1}
											/>
										))}
									</>
								)}
							</BreadcrumbList>
						</Breadcrumb>
					</div>
					<div className="flex shrink-0 items-center gap-2 md:max-[68.8125rem]:gap-1 [&>button]:shadow-none [&>button:has([data-slot=avatar])]:border-0 [&>button:has([data-slot=avatar])]:bg-transparent [&>button:has([data-slot=avatar])]:p-0">
						<Button
							variant="outline"
							className="gap-2 bg-background px-2 text-[13px] text-muted-foreground min-[68.8125rem]:mr-2 min-[68.8125rem]:px-3 max-[68.8125rem]:[&>span]:hidden max-[68.8125rem]:[&>kbd]:hidden"
							onClick={openSearch}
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
							header={
								<div className="flex flex-col gap-0.5">
									<span className="font-medium text-foreground">{userName}</span>
									{user?.email && (
										<span className="text-[11px] font-normal text-muted-foreground">
											{user.email}
										</span>
									)}
									{user?.roleName && (
										<span className="text-[11px] font-normal text-muted-foreground">
											{user.roleName}
										</span>
									)}
								</div>
							}
							trigger={
								<Avatar>
									<AvatarFallback>{initials || 'AD'}</AvatarFallback>
								</Avatar>
							}
							items={[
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
								{
									label: 'Sign out',
									danger: true,
									onClick: () => {
										void authClient
											.signOut()
											.then(() => window.location.assign('/login'));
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
					<div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:gap-6 *:my-0 *:min-w-0 *:data-[slot=button]:justify-self-start">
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
				onOpenChange={(open) => {
					if (open) openSearch();
					else closeSearch();
				}}
				onCloseAutoFocus={(event) => {
					const target = searchReturnFocusRef.current;
					searchReturnFocusRef.current = null;
					if (target && target.isConnected) {
						event.preventDefault();
						target.focus();
					}
				}}
				title="Search workspace"
				description="Find a page or action. Use Up/Down arrows and Enter, or Command/Control + K."
			>
				<InputGroup className="w-full mb-4">
					<Search size={17} />
					<InputGroupInput
						ref={searchInputRef}
						aria-label="Search pages"
						aria-activedescendant={
							safeActiveSearchIndex >= 0
								? `global-search-option-${safeActiveSearchIndex}`
								: undefined
						}
						placeholder="Search pages or actions…"
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setActiveSearchIndex(0);
						}}
						onKeyDown={(event) => {
							if (sectionResults.length === 0) return;
							if (event.key === 'ArrowDown') {
								event.preventDefault();
								setActiveSearchIndex((idx) => (idx + 1) % sectionResults.length);
							} else if (event.key === 'ArrowUp') {
								event.preventDefault();
								setActiveSearchIndex(
									(idx) =>
										(idx - 1 + sectionResults.length) % sectionResults.length,
								);
							} else if (event.key === 'Enter' && safeActiveSearchIndex >= 0) {
								event.preventDefault();
								const target = sectionResults[safeActiveSearchIndex];
								if (target) {
									searchReturnFocusRef.current = null;
									closeSearch();
									void navigate({ to: target.href as '/' });
								}
							}
						}}
					/>
				</InputGroup>
				<div
					role="listbox"
					aria-label="Search results"
					className="max-h-87.5 overflow-auto [&>a]:flex [&>a]:items-center [&>a]:gap-3 [&>a]:rounded-md [&>a]:p-3 [&>a]:text-[13px] [&>a:hover]:bg-muted"
				>
					{sectionResults.map((item, idx) => (
						<NavLink
							key={item.href}
							id={`global-search-option-${idx}`}
							role="option"
							aria-selected={idx === safeActiveSearchIndex}
							href={item.href}
							activeOptions={{ exact: true }}
							onClick={() => {
								searchReturnFocusRef.current = null;
								closeSearch();
							}}
							onMouseEnter={() => setActiveSearchIndex(idx)}
							className={
								idx === safeActiveSearchIndex
									? 'bg-accent text-accent-foreground'
									: undefined
							}
						>
							<item.icon size={16} />
							<span>{item.label}</span>
							<span className="ml-auto text-xs text-muted-foreground">
								{item.group ?? 'Page'}
							</span>
						</NavLink>
					))}
					{sectionResults.length === 0 && (
						<Empty description="No matching workspace pages found." />
					)}
				</div>
			</Modal>
		</SidebarProvider>
	);
}

function BreadcrumbStep({
	href,
	label,
	isId,
	last,
}: {
	href: string;
	label: string;
	isId: boolean;
	last: boolean;
}) {
	return (
		<>
			<BreadcrumbSeparator className={last ? 'hidden md:block' : 'hidden xl:block'} />
			<BreadcrumbItem className={last ? 'min-w-0' : 'hidden truncate xl:block'}>
				{last ? (
					<BreadcrumbPage className={isId ? 'font-mono' : undefined}>
						{label}
					</BreadcrumbPage>
				) : (
					<NavLink
						href={href}
						activeOptions={{ exact: true }}
						activeProps={{ 'aria-current': undefined }}
						className={isId ? 'font-mono' : undefined}
					>
						{label}
					</NavLink>
				)}
			</BreadcrumbItem>
		</>
	);
}
