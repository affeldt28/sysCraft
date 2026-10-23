import { securityCommandSchema } from '@ferrix/api-contract';
import { createServerFn } from '@tanstack/react-start';
export const getSecurityOverview = createServerFn({ method: 'GET' }).handler(() =>
	import('./server/action').then(({ run }) =>
		run('security.read', async (_, requestId) =>
			(await import('./server/security')).securityOverview(requestId),
		),
	),
);

export const mutateSecurity = createServerFn({ method: 'POST' })
	.validator(securityCommandSchema)
	.handler(({ data }) =>
		import('./server/action').then(({ run }) =>
			run('security.command', async (actor) =>
				(await import('./server/security-management')).commandSecurity(data, actor),
			),
		),
	);
