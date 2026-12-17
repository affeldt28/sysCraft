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
			label="Website sections"
			items={tabNames.map((v) => ({
				label: v === 'wordpress' ? 'WordPress' : v[0]!.toUpperCase() + v.slice(1),
				href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
			}))}
		/>
	);
}
