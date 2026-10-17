import { createServerFn } from '@tanstack/react-start';
export const setupDevelopmentAdmin = createServerFn({ method: 'POST' })
	.validator((input: unknown) => input)
	.handler(async ({ data }) => {
		const { managedDevelopment } = await import('./server/db');
		if (!managedDevelopment())
			return { error: 'Initial setup is available only in managed local development.' };
		const { getRequestHeaders } = await import('@tanstack/react-start/server');
		const origin = getRequestHeaders().get('origin');
		if (
			origin !== process.env.BETTER_AUTH_URL ||
			!['127.0.0.1', 'localhost'].includes(new URL(origin).hostname)
		)
			return { error: 'Open setup from the local development address.' };
		try {
			const { createInitialAdmin } = await import('./server/initial-admin');
			await createInitialAdmin(data);
			return { error: null };
		} catch {
			return {
				error: 'Setup failed. Choose a valid email and a password of 12–128 characters. If an administrator already exists, sign in.',
			};
		}
	});
