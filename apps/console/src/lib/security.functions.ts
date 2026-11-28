import { securityCommandSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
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
			run('security.command', async (actor, requestId) =>
				(await import('./server/security-management')).commandSecurity(
					data,
					actor,
					requestId,
				),
			),
		),
	);

export const getSecurityHardening = createServerFn({ method: 'GET' })
	.validator((value: unknown) => import('zod').then(({ z }) => z.uuid().parse(value)))
	.handler(({ data }) =>
		import('./server/action').then(({ run }) =>
			run('security.hardening.read', async (_, requestId) => {
				const { server } = await import('./server/infrastructure');
				const host = await server(data);
				const { securityHardeningSchema } = await import('@syscraft/api-contract');
				return (await import('./server/agent')).agentQuery(
					host.endpointRef,
					'/api/v1/security/hardening',
					securityHardeningSchema,
					requestId,
				);
			}),
		),
	);

export const getSecurityHistory = createServerFn({ method: 'GET' }).handler(() =>
	import('./server/action').then(({ run }) =>
		run('security.history.read', async () =>
			(await import('./server/security-history')).securityHistory(),
		),
	),
);

export const getSecurityNotifications = createServerFn({ method: 'GET' }).handler(() =>
	import('./server/action').then(({ run }) =>
		run('security.notifications.read', async () =>
			(await import('./server/security-notifications')).securityNotifications(),
		),
	),
);
export const markSecurityNotificationsRead = createServerFn({ method: 'POST' })
	.validator(z.string().max(200).optional())
	.handler(({ data }) =>
		import('./server/action').then(({ run }) =>
			run('security.notifications.acknowledge', async () => {
				await (await import('./server/security-notifications')).readSecurityNotifications(
					data,
				);
				return { ok: true };
			}),
		),
	);

export const getSecurityAnalytics = createServerFn({ method: 'GET' }).handler(() =>
	import('./server/action').then(({ run }) =>
		run('security.analytics.read', async () =>
			(await import('./server/security-history')).securityAnalytics(),
		),
	),
);
