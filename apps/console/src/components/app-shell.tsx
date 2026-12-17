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
import { m } from '@/paraglide/messages';
import { getLocale, setLocale } from '@/paraglide/runtime';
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

function getNavigationGroups(): Array<{ label: string; items: NavEntry[] }> {
	return [
		{
			label: m.nav_group_hosting(),
			items: [
				{ label: m.nav_overview(), href: '/', icon: LayoutDashboard },
				{ label: m.nav_projects(), href: '/projects', icon: Inbox },
				{ label: m.nav_websites_domains(), href: '/websites', icon: Globe },
				{ label: m.nav_maintenance(), href: '/maintenance', icon: RefreshCw },
				{ label: m.nav_php(), href: '/php', icon: Terminal },
				{ label: m.nav_databases(), href: '/databases', icon: Database },
				{ label: m.nav_backups(), href: '/backups', icon: Archive },
			],
		},
		{
			label: m.nav_group_server_management(),
			items: [
				{ label: m.nav_containers(), href: '/containers', icon: Box },
				{ label: m.nav_servers(), href: '/servers', icon: Server },
				{ label: m.nav_proxy(), href: '/proxy', icon: SlidersHorizontal },
				{ label: m.nav_security(), href: '/security', icon: Shield },
			],
		},
		{
			label: m.nav_group_administration(),
			items: [
				{ label: m.nav_activity(), href: '/activity', icon: Activity },
				{ label: m.nav_notifications(), href: '/notifications', icon: Bell },
				{ label: m.nav_users_roles(), href: '/settings/users', icon: User },
				{ label: m.nav_settings(), href: '/settings', icon: Settings },
			],
		},
	];
}

function getSecondarySearchEntries(): NavEntry[] {
	return [
		{
			label: m.nav_add_website(),
			href: '/websites/new',
			icon: Globe,
			group: m.shell_search_group_action(),
		},
		{
			label: m.nav_register_server(),
			href: '/servers/new',
			icon: Server,
			group: m.shell_search_group_action(),
		},
		{
			label: m.nav_deploy_container(),
			href: '/containers/new',
			icon: Box,
			group: m.shell_search_group_action(),
		},
		{
			label: m.nav_container_images(),
			href: '/containers/images',
			icon: Box,
			group: m.nav_containers(),
		},
		{
			label: m.nav_container_networks(),
			href: '/containers/networks',
			icon: Box,
			group: m.nav_containers(),
		},
		{
			label: m.nav_container_volumes(),
			href: '/containers/volumes',
			icon: Box,
			group: m.nav_containers(),
		},
		{
			label: m.nav_create_database(),
			href: '/databases/new',
			icon: Database,
			group: m.shell_search_group_action(),
		},
		{
			label: m.nav_database_instances(),
			href: '/databases/instances',
			icon: Database,
			group: m.nav_databases(),
		},
		{
			label: m.nav_backup_schedules(),
			href: '/backups/schedules',
			icon: Archive,
			group: m.nav_backups(),
		},
		{
			label: m.nav_backup_storage(),
			href: '/backups/storage',
			icon: Archive,
			group: m.nav_backups(),
		},
		{
			label: m.nav_maintenance_schedules(),
			href: '/maintenance/schedules',
			icon: RefreshCw,
			group: m.nav_maintenance(),
		},
		{
			label: m.nav_security_alerts(),
			href: '/security/alerts',
			icon: Shield,
			group: m.nav_security(),
		},
		{
			label: m.nav_security_policies(),
			href: '/security/policies',
			icon: Shield,
			group: m.nav_security(),
		},
		{
			label: m.nav_account_settings(),
			href: '/settings/account',
			icon: User,
			group: m.nav_settings(),
		},
		{
			label: m.nav_appearance_themes(),
			href: '/settings/appearance',
			icon: Settings,
			group: m.nav_settings(),
		},
		{
			label: m.nav_api_integrations(),
			href: '/settings/api',
			icon: Settings,
			group: m.nav_settings(),
		},
		{
			label: m.nav_advanced_settings(),
			href: '/settings/advanced',
			icon: Settings,
			group: m.nav_settings(),
		},
		{
			label: m.nav_about_syscraft(),
			href: '/settings/about',
			icon: Settings,
			group: m.nav_settings(),
		},
		{
			label: m.nav_credits_ai_models(),
			href: '/settings/credits',
			icon: Settings,
			group: m.nav_settings(),
		},
	];
}

function getSegmentLabels(): Record<string, string> {
	return {
		php: m.nav_php(),
		api: m.nav_api_integrations(),
		proxy: m.nav_proxy(),
		users: m.nav_users_roles(),
		wordpress: m.nav_wordpress(),
		nginx: m.nav_nginx(),
		'github-static': m.nav_github_static(),
		'github-compose': m.nav_github_compose(),
		deployments: m.nav_deployments(),
		environments: m.nav_environments(),
		staging: m.nav_staging(),
		appsec: m.nav_appsec(),
		allowlists: m.nav_allowlists(),
		credits: m.nav_credits_ai(),
		new: m.nav_new(),
		settings: m.nav_settings(),
		websites: m.nav_websites(),
		containers: m.nav_containers(),
		databases: m.nav_databases(),
		backups: m.nav_backups(),
		maintenance: m.nav_maintenance(),
		security: m.nav_security(),
		projects: m.nav_projects(),
		servers: m.nav_servers(),
		activity: m.nav_activity(),
		notifications: m.nav_notifications(),
		general: m.nav_general(),
		account: m.nav_account(),
		appearance: m.nav_appearance(),
		advanced: m.nav_advanced(),
		about: m.nav_about(),
		schedules: m.nav_schedules(),
		history: m.nav_history(),
		storage: m.nav_storage(),
		instances: m.nav_instances(),
		images: m.nav_images(),
		networks: m.nav_networks(),
		volumes: m.nav_volumes(),
		logs: m.nav_logs(),
		metrics: m.nav_metrics(),
		services: m.nav_services(),
		domains: m.nav_domains(),
		files: m.nav_files(),
		clone: m.nav_clone(),
		alerts: m.nav_alerts(),
		decisions: m.nav_decisions(),
		policies: m.nav_policies(),
	};
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_RE = /^[0-9a-f]{12,64}$/i;

function formatBreadcrumbSegment(
	segment: string,
	segmentLabels: Record<string, string>,
): { label: string; isId: boolean } {
	const mapped = segmentLabels[segment.toLowerCase()];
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
	const locale = getLocale();
	const visibleGroups = useMemo(
		() =>
			getNavigationGroups()
				.map((group) => ({
					...group,
					items: group.items.filter((item) => canSeeNavigationItem(item.href, user)),
				}))
				.filter((group) => group.items.length > 0),
		[locale, user],
	);
	const navigation = useMemo(
		() =>
			visibleGroups.flatMap((group) =>
				group.items.map((item) => ({ ...item, group: group.label })),
			),
		[visibleGroups],
	);
	const secondaryEntries = useMemo(() => {
		void locale;
		return getSecondarySearchEntries();
	}, [locale]);
	const segmentLabels = useMemo(() => {
		void locale;
		return getSegmentLabels();
	}, [locale]);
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
		for (const item of secondaryEntries) {
			if (!seen.has(item.href) && canSeeNavigationItem(item.href, user)) {
				seen.add(item.href);
				combined.push(item);
			}
		}
		return combined;
	}, [navigation, secondaryEntries, user]);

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
						aria-label={m.shell_home_aria()}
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
					aria-label={m.shell_main_nav_aria()}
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
																? m.shell_unread_compact_title({
																		label: item.label,
																		count: unread,
																	})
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
																? m.shell_unread_sr({
																		count: unread,
																	})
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
		...formatBreadcrumbSegment(segment, segmentLabels),
	}));
	const safeActiveSearchIndex =
		sectionResults.length === 0 ? -1 : Math.min(activeSearchIndex, sectionResults.length - 1);
	const userName = user?.name ?? m.common_administrator();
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
				{m.shell_skip_to_content()}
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
										<BreadcrumbPage>{m.nav_overview()}</BreadcrumbPage>
									</BreadcrumbItem>
								) : (
									<>
										<BreadcrumbItem className="hidden shrink-0 md:block">
											<NavLink
												href="/"
												activeOptions={{ exact: true }}
												activeProps={{ 'aria-current': undefined }}
											>
												{m.nav_home()}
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
							aria-label={m.shell_open_search_aria()}
						>
							<Search size={15} />
							<span>{m.shell_search_trigger()}</span>
							<kbd className="ml-3.5 rounded-[3px] border px-1 py-0.5 text-xs tracking-normal">
								⌘ K
							</kbd>
						</Button>
						<ThemeToggle />
						<Actions
							label={m.shell_open_user_menu_aria()}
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
									label: m.shell_profile_settings(),
									onClick: () => {
										void navigate({ to: '/settings/account' });
									},
								},
								{
									label: m.shell_workspace_preferences(),
									onClick: () => {
										void navigate({ to: '/settings/appearance' });
									},
								},
								{
									label: m.shell_switch_language(),
									onClick: () => {
										void setLocale(getLocale() === 'de' ? 'en' : 'de');
									},
								},
								{
									label: m.shell_sign_out(),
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
					<span>{m.app_tagline()}</span>
					<span>{m.app_footer_area()}</span>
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
				title={m.shell_search_title()}
				description={m.shell_search_description()}
			>
				<InputGroup className="w-full mb-4">
					<Search size={17} />
					<InputGroupInput
						ref={searchInputRef}
						aria-label={m.shell_search_input_aria()}
						aria-activedescendant={
							safeActiveSearchIndex >= 0
								? `global-search-option-${safeActiveSearchIndex}`
								: undefined
						}
						placeholder={m.shell_search_placeholder()}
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
					aria-label={m.shell_search_results_aria()}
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
								{item.group ?? m.shell_search_group_page()}
							</span>
						</NavLink>
					))}
					{sectionResults.length === 0 && <Empty description={m.shell_search_empty()} />}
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
