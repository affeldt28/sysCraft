import { m } from '@/paraglide/messages';
import { Tabs } from './shared/ui';

export type WebsiteTab =
	| 'overview'
	| 'domains'
	| 'wordpress'
	| 'staging'
	| 'maintenance'
	| 'deployments'
	| 'environments'
	| 'files'
	| 'security'
	| 'settings'
	| 'logs'
	| 'activity'
	| 'clone';

export function getWebsiteTabNames(siteType?: string): Exclude<WebsiteTab, 'clone'>[] {
	if (siteType === 'git-static' || siteType === 'git-docker') {
		return [
			'overview',
			'domains',
			'deployments',
			'environments',
			'files',
			'settings',
			'logs',
			'activity',
		];
	}
	if (siteType === 'default-nginx') {
		return [
			'overview',
			'domains',
			'environments',
			'files',
			'security',
			'settings',
			'logs',
			'activity',
		];
	}
	return [
		'overview',
		'domains',
		'wordpress',
		'staging',
		'maintenance',
		'environments',
		'files',
		'security',
		'settings',
		'logs',
		'activity',
	];
}

function getWebsiteTabLabel(tab: Exclude<WebsiteTab, 'clone'>): string {
	switch (tab) {
		case 'overview':
			return m.nav_overview();
		case 'domains':
			return m.nav_domains();
		case 'wordpress':
			return m.nav_wordpress();
		case 'staging':
			return m.nav_staging();
		case 'maintenance':
			return m.nav_maintenance();
		case 'deployments':
			return m.nav_deployments();
		case 'environments':
			return m.nav_environments();
		case 'files':
			return m.nav_files();
		case 'security':
			return m.nav_security();
		case 'settings':
			return m.nav_settings();
		case 'logs':
			return m.nav_logs();
		case 'activity':
			return m.nav_activity();
	}
}

export function WebsiteTabs({
	id,
	active,
	siteType,
}: {
	id: string;
	active: WebsiteTab | (string & {});
	siteType?: string;
}) {
	const tabNames = getWebsiteTabNames(siteType);
	const activeHref =
		active === 'overview' || active === 'clone'
			? `/websites/${id}`
			: `/websites/${id}/${active}`;
	return (
		<Tabs
			active={activeHref}
			label={m.website_sections_label()}
			items={tabNames.map((v) => ({
				label: getWebsiteTabLabel(v),
				href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
			}))}
		/>
	);
}
