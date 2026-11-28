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
			<body className="motion-reduce:[&_*]:animate-none! motion-reduce:[&_*]:transition-none! [&_:where(a,button,input,select,textarea,[tabindex]):focus-visible]:outline-2 [&_:where(a,button,input,select,textarea,[tabindex]):focus-visible]:outline-solid [&_:where(a,button,input,select,textarea,[tabindex]):focus-visible]:outline-offset-3 [&_:where(a,button,input,select,textarea,[tabindex]):focus-visible]:outline-ring [&_:where(h1)]:font-heading [&_:where(h1)]:text-[clamp(1.5rem,2vw,2rem)] [&_:where(h1)]:leading-tight [&_:where(h1)]:font-bold [&_:where(h1)]:tracking-tight [&_:where(h2)]:font-heading [&_:where(h2)]:text-lg [&_:where(h2)]:font-semibold [&_code]:font-mono [&_code]:text-[13px] [&_pre]:font-mono [&_:is(code,pre)]:[font-variant-ligatures:none]">
				<RuntimeProvider value={access}>
					<MockProvider>
						<FeedbackProvider>
							{publicPage ? (
								<Outlet />
							) : (
								<AppShell>
									{access.release && (
										<aside className="space-y-2 rounded-md border bg-info-surface p-4 text-sm text-foreground">
											<p>
												SysCraft {access.release.tag} is available on
												GitHub. Installed source{' '}
												<code className="wrap-anywhere">
													{access.release.installedRef}
												</code>
												.
											</p>
											<p>
												<a
													className="underline underline-offset-4"
													href={access.release.url}
												>
													Release notes
												</a>
												<span> · Install on the console host with </span>
												<code className="wrap-anywhere">
													sudo syscraft update {access.release.tag}
												</code>
											</p>
										</aside>
									)}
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
