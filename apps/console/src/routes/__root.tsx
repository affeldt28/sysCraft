import {
	createRootRoute,
	HeadContent,
	Outlet,
	redirect,
	Scripts,
	useRouterState,
} from '@tanstack/react-router';
import { AppShell } from '@/components/app-shell';
import { FeedbackProvider } from '@/components/shared/ui';
import { LivePages } from '@/features/live';
import { RuntimeProvider } from '@/lib/live-context';
import { MockProvider } from '@/lib/mock/context';
import { getAccess } from '@/lib/session.functions';
import styles from '@/styles/globals.css?url';

const themeScript = `(function(){try{var t=localStorage.getItem('syscraft-theme');document.documentElement.classList.toggle('dark',t==='dark'||(t!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches))}catch{}})()`;
export const Route = createRootRoute({
	beforeLoad: async ({ location }) => {
		const access = await getAccess();
		if (access.needsSetup && location.pathname !== '/setup') throw redirect({ to: '/setup' });
		if (!access.needsSetup && location.pathname === '/setup')
			throw redirect({ to: access.user ? '/' : '/login' });
		if (
			access.mode === 'live' &&
			!access.user &&
			location.pathname !== '/login' &&
			location.pathname !== '/setup' &&
			!['/health', '/ready'].includes(location.pathname)
		)
			throw redirect({ to: '/login' });
		return { access };
	},
	head: () => ({
		meta: [
			{ charSet: 'utf-8' },
			{ name: 'viewport', content: 'width=device-width, initial-scale=1' },
			{ title: 'SysCraft — Hosting control panel' },
			{ name: 'application-name', content: 'SysCraft' },
			{
				name: 'description',
				content: 'Manage your websites, containers and servers with SysCraft.',
			},
		],
		links: [
			{ rel: 'stylesheet', href: styles },
			{ rel: 'icon', type: 'image/svg+xml', href: '/brand/favicon.svg' },
		],
	}),
	component: Root,
	notFoundComponent: () => <p>Page not found.</p>,
	errorComponent: () => (
		<p role="alert">
			This page could not load. Check the application connection and try again.
		</p>
	),
});
function Root() {
	const { access } = Route.useRouteContext();
	const path = useRouterState({ select: (state) => state.location.pathname });
	const publicPage = path === '/login' || path === '/setup';
	return (
		<html lang="en" suppressHydrationWarning>
			<head>
				<HeadContent />
				<script>{themeScript}</script>
			</head>
			<body>
				<RuntimeProvider value={access}>
					<MockProvider>
						<FeedbackProvider>
							{publicPage ? (
								<Outlet />
							) : (
								<AppShell>
									<LivePages>
										<Outlet />
									</LivePages>
								</AppShell>
							)}
						</FeedbackProvider>
					</MockProvider>
				</RuntimeProvider>
				<Scripts />
			</body>
		</html>
	);
}
