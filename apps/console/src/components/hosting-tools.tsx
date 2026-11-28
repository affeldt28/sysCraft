import { Activity, Archive, Globe, Settings, Shield, Terminal } from '@/components/ui/icons';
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
	{ label: 'Security', description: 'Protection and access', page: 'security', icon: Shield },
	{
		label: 'Hosting settings',
		description: 'PHP and runtime settings',
		page: 'settings',
		icon: Settings,
	},
	{ label: 'Logs', description: 'Requests and diagnostics', page: 'logs', icon: Activity },
	{ label: 'Backups', description: 'Recovery and schedules', page: 'backups', icon: Archive },
];

export function HostingTools({ id, live = false }: { id: string; live?: boolean }) {
	const available = tools.filter((tool) =>
		live ? tool.page !== 'backups' : !['wordpress', 'security'].includes(tool.page),
	);
	return (
		<section
			className="mb-5 grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] overflow-hidden rounded-lg border bg-card md:mb-6"
			aria-label="Website management tools"
		>
			{available.map((tool) => (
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
