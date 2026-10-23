import { createServerFn } from '@tanstack/react-start';
export const getSecurityOverview = createServerFn({ method: 'GET' }).handler(() =>
	import('./server/action').then(({ run }) =>
		run('security.read', async (_, requestId) =>
			(await import('./server/security')).securityOverview(requestId),
		),
	),
);
