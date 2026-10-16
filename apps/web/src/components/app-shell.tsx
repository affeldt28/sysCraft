import { Link } from '@tanstack/react-router';
import { LayoutDashboard, Server } from 'lucide-react';
import type { ReactNode } from 'react';
import { ThemeToggle } from './theme-toggle';

export function AppShell({ children }: { children: ReactNode }) {
	return (
		<div className="min-h-screen bg-background text-foreground md:grid md:grid-cols-[240px_1fr]">
			<aside className="border-b border-border bg-card p-5 md:min-h-screen md:border-r md:border-b-0">
				<Link
					to="/"
					className="flex items-center gap-3 text-xl font-semibold tracking-tight"
				>
					<span className="rounded-lg bg-primary p-2 text-primary-foreground">
						<Server size={20} />
					</span>
					Ferrix
				</Link>
				<nav aria-label="Main navigation" className="mt-8">
					<Link
						to="/"
						aria-current="page"
						className="flex items-center gap-3 rounded-md bg-muted px-3 py-2 text-sm font-medium"
					>
						<LayoutDashboard size={17} />
						Dashboard
					</Link>
				</nav>
				<p className="mt-8 text-xs text-muted-foreground">Local development</p>
			</aside>
			<div>
				<header className="flex h-20 items-center justify-between border-b border-border px-6 md:px-10">
					<span className="text-sm text-muted-foreground">Overview</span>
					<ThemeToggle />
				</header>
				<main className="mx-auto max-w-5xl p-6 md:p-10">{children}</main>
			</div>
		</div>
	);
}
