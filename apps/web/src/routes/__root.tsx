import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import { AppShell } from '@/components/app-shell';
import styles from '@/styles/globals.css?url';

const themeScript = `(function(){try{var t=localStorage.getItem('ferrix-theme');document.documentElement.classList.toggle('dark',t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches))}catch{}})()`;
export const Route = createRootRoute({
	head: () => ({
		meta: [
			{ charSet: 'utf-8' },
			{ name: 'viewport', content: 'width=device-width, initial-scale=1' },
			{ title: 'Ferrix — Dashboard' },
		],
		links: [{ rel: 'stylesheet', href: styles }],
	}),
	component: Root,
	notFoundComponent: () => <p>Page not found.</p>,
	errorComponent: () => (
		<p role="alert">
			The dashboard could not load. Check the server configuration and try again.
		</p>
	),
});
function Root() {
	return (
		<html lang="en" suppressHydrationWarning>
			<head>
				<HeadContent />
				<script>{themeScript}</script>
			</head>
			<body>
				<AppShell>
					<Outlet />
				</AppShell>
				<Scripts />
			</body>
		</html>
	);
}
