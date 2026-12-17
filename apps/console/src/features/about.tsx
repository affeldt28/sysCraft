import { BrandLogo } from '@/components/brand-logo';
import { Card, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ExternalLink, Globe } from '@/components/ui/icons';
import { type BuildStats, buildStats, components } from '@/lib/build-stats';
import { type RuntimeUser, useRuntime } from '@/lib/live-context';

export const settingsTabs = [
	{ label: 'General', href: '/settings' },
	{ label: 'Appearance', href: '/settings/appearance' },
	{ label: 'Account', href: '/settings/account' },
	{ label: 'Integrations', href: '/settings/api' },
	{ label: 'Users & Roles', href: '/settings/users' },
	{ label: 'About', href: '/settings/about' },
	{ label: 'Credits & AI', href: '/settings/credits' },
];

export function visibleSettingsTabs(user: RuntimeUser | null | undefined) {
	const canManageUsers = Boolean(user?.isAdmin || user?.permissions?.includes('users.manage'));
	return settingsTabs.filter((tab) => tab.href !== '/settings/users' || canManageUsers);
}

export function AboutPage({ stats = buildStats }: { stats?: BuildStats }) {
	const { user } = useRuntime();
	return (
		<>
			<PageHeader
				title="About SysCraft"
				description="Product overview, architecture, and source repository."
			/>
			<Tabs items={visibleSettingsTabs(user)} active="/settings/about" />
			<Card>
				<div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex min-w-0 flex-col gap-3">
						<BrandLogo />
						<p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
							Self-hosted control panel for websites, containers, databases and
							servers. Built openly with TypeScript, React, TanStack Start and a
							private Rust agent.
						</p>
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-center">
						<Button asChild variant="outline">
							<a href={stats.repositoryUrl} target="_blank" rel="noreferrer noopener">
								<Globe size={15} />
								<span>Source repository</span>
								<ExternalLink size={14} className="text-muted-foreground" />
							</a>
						</Button>
					</div>
				</div>
			</Card>
			<Card title="Components">
				<dl className="grid gap-5 sm:grid-cols-2">
					{components.map(({ id, name, description }) => (
						<div key={id}>
							<dt className="font-medium">{name}</dt>
							<dd className="mt-1 text-sm leading-relaxed text-muted-foreground">
								{description}
							</dd>
						</div>
					))}
				</dl>
			</Card>
		</>
	);
}
