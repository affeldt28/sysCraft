import { Activity, ArrowUpRight, Globe, Settings, Shield, Terminal } from '@/components/ui/icons';
import { m } from '@/paraglide/messages';
import { NavLink } from './shared/ui';

export function HostingTools({ id, siteType }: { id: string; siteType?: string }) {
	const isGit = siteType === 'git-static' || siteType === 'git-docker';
	const tools = [
		{
			label: m.website_tool_domains_label(),
			description: m.website_tool_domains_desc(),
			page: 'domains',
			icon: Globe,
		},
		{
			label: m.website_tool_wp_label(),
			description: m.website_tool_wp_desc(),
			page: 'wordpress',
			icon: Terminal,
		},
		{
			label: m.website_tool_deployments_label(),
			description: m.website_tool_deployments_desc(),
			page: 'deployments',
			icon: ArrowUpRight,
		},
		{
			label: m.website_tool_security_label(),
			description: m.website_tool_security_desc(),
			page: 'security',
			icon: Shield,
		},
		{
			label: m.website_tool_settings_label(),
			description: isGit
				? m.website_tool_settings_desc_git()
				: m.website_tool_settings_desc_php(),
			page: 'settings',
			icon: Settings,
		},
		{
			label: m.website_tool_logs_label(),
			description: m.website_tool_logs_desc(),
			page: 'logs',
			icon: Activity,
		},
	];
	const visibleTools = tools.filter((tool) => {
		if (tool.page === 'wordpress') return !siteType || siteType === 'wordpress';
		if (tool.page === 'deployments') return isGit;
		if (tool.page === 'security') return !isGit;
		return true;
	});
	return (
		<section
			className="mb-5 grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] overflow-hidden rounded-lg border bg-card md:mb-6"
			aria-label={m.website_tools_aria()}
		>
			{visibleTools.map((tool) => (
				<NavLink
					key={tool.page}
					href={`/websites/${id}/${tool.page}`}
					className="flex items-center gap-3.5 p-5 text-accent-text shadow-[1px_0_var(--border),0_1px_var(--border)] transition-colors hover:bg-muted [&>svg]:shrink-0 [&_strong]:block [&_strong]:text-sm [&_strong]:font-normal [&_span>span]:mt-[3px] [&_span>span]:block [&_span>span]:text-xs [&_span>span]:text-muted-foreground"
				>
					<tool.icon size={25} aria-hidden="true" />
					<span>
						<strong>{tool.label}</strong>
						<span>{tool.description}</span>
					</span>
				</NavLink>
			))}
		</section>
	);
}
