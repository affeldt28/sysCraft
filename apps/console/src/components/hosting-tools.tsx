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
		<section className="hosting-tools" aria-label="Website management tools">
			{available.map((tool) => (
				<NavLink
					key={tool.page}
					href={`/websites/${id}/${tool.page}`}
					className="hosting-tool"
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
