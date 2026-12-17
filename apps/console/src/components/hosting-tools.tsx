import { Activity, ArrowUpRight, Globe, Settings, Shield, Terminal } from '@/components/ui/icons';
import { NavLink } from './shared/ui';

const tools = [
	{
		label: 'Hosting & domains',
		description: 'Domains and aliases',
		page: 'domains',
		icon: Globe,
	},
	{
		label: 'WordPress',
		description: 'Manage your installation',
		page: 'wordpress',
		icon: Terminal,
	},
	{
		label: 'Deployments',
		description: 'Builds and revisions',
		page: 'deployments',
		icon: ArrowUpRight,
	},
	{ label: 'Security', description: 'Protection and access', page: 'security', icon: Shield },
	{
		label: 'Hosting settings',
		description: 'PHP and runtime settings',
		page: 'settings',
		icon: Settings,
	},
	{ label: 'Logs', description: 'Requests and diagnostics', page: 'logs', icon: Activity },
];

export function HostingTools({ id, siteType }: { id: string; siteType?: string }) {
	const isGit = siteType === 'git-static' || siteType === 'git-docker';
	const visibleTools = tools
		.filter((tool) => {
			if (tool.page === 'wordpress') return !siteType || siteType === 'wordpress';
			if (tool.page === 'deployments') return isGit;
			if (tool.page === 'security') return !isGit;
			return true;
		})
		.map((tool) =>
			tool.page === 'settings' && isGit
				? { ...tool, description: 'Runtime and build settings' }
				: tool,
		);
	return (
		<section
			className="mb-5 grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] overflow-hidden rounded-lg border bg-card md:mb-6"
			aria-label="Website management tools"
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
