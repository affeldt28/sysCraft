import { BrandLogo } from '@/components/brand-logo';
import { Card, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ExternalLink, Globe } from '@/components/ui/icons';
import { type BuildStats, buildStats, components } from '@/lib/build-stats';
import { type RuntimeUser, useRuntime } from '@/lib/live-context';
import { m } from '@/paraglide/messages';

const componentDescriptions: Record<(typeof components)[number]['id'], () => string> = {
	agent: () => m.about_component_agent_desc(),
	console: () => m.about_component_console_desc(),
	core: () => m.about_component_core_desc(),
	database: () => m.about_component_database_desc(),
};

export function visibleSettingsTabs(user: RuntimeUser | null | undefined) {
	const canManageUsers = Boolean(user?.isAdmin || user?.permissions?.includes('users.manage'));
	const tabs = [
		{ label: m.nav_general(), href: '/settings' },
		{ label: m.nav_appearance(), href: '/settings/appearance' },
		{ label: m.nav_account(), href: '/settings/account' },
		{ label: m.settings_tab_integrations(), href: '/settings/api' },
		{ label: m.nav_users_roles(), href: '/settings/users' },
		{ label: m.nav_about(), href: '/settings/about' },
		{ label: m.nav_credits_ai(), href: '/settings/credits' },
	];
	return tabs.filter((tab) => tab.href !== '/settings/users' || canManageUsers);
}

export function AboutPage({ stats = buildStats }: { stats?: BuildStats }) {
	const { user } = useRuntime();
	return (
		<>
			<PageHeader title={m.nav_about_syscraft()} description={m.about_description()} />
			<Tabs
				items={visibleSettingsTabs(user)}
				active="/settings/about"
				label={m.settings_tabs_aria()}
			/>
			<Card>
				<div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex min-w-0 flex-col gap-3">
						<BrandLogo />
						<p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
							{m.about_lead()}
						</p>
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-center">
						<Button asChild variant="outline">
							<a href={stats.repositoryUrl} target="_blank" rel="noreferrer noopener">
								<Globe size={15} />
								<span>{m.about_source_repo()}</span>
								<ExternalLink size={14} className="text-muted-foreground" />
							</a>
						</Button>
					</div>
				</div>
			</Card>
			<Card title={m.about_components_title()}>
				<dl className="grid gap-5 sm:grid-cols-2">
					{components.map(({ id, name, description }) => (
						<div key={id}>
							<dt className="font-medium">{name}</dt>
							<dd className="mt-1 text-sm leading-relaxed text-muted-foreground">
								{componentDescriptions[id]?.() ?? description}
							</dd>
						</div>
					))}
				</dl>
			</Card>
		</>
	);
}
