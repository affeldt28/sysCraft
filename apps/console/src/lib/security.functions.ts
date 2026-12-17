import { securityCommandSchema } from '@syscraft/api-contract';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runPermittedAction } from './server-action';

export const getSecurityOverview = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('security.read', 'infrastructure.read', async (_, requestId) =>
		(await import('./server/security')).securityOverview(requestId),
	),
);

export const mutateSecurity = createServerFn({ method: 'POST' })
	.validator(securityCommandSchema)
	.handler(({ data }) =>
		runPermittedAction('security.command', 'infrastructure.manage', async (actor, requestId) =>
			(await import('./server/security-management')).commandSecurity(data, actor, requestId),
		),
	);

export const getSecurityHardening = createServerFn({ method: 'GET' })
	.validator(z.uuid())
	.handler(({ data }) =>
		runPermittedAction(
			'security.hardening.read',
			'infrastructure.read',
			async (_, requestId) => {
				const { server } = await import('./server/infrastructure');
				const host = await server(data);
				const { securityHardeningSchema } = await import('@syscraft/api-contract');
				return (await import('./server/agent')).agentQuery(
					host.endpointRef,
					'/api/v1/security/hardening',
					securityHardeningSchema,
					requestId,
				);
			},
		),
	);

export const getSecurityHistory = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('security.history.read', 'infrastructure.read', async () =>
		(await import('./server/security-history')).securityHistory(),
	),
);

export const getSecurityNotifications = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('security.notifications.read', 'infrastructure.read', async () =>
		(await import('./server/security-notifications')).securityNotifications(),
	),
);
export const markSecurityNotificationsRead = createServerFn({ method: 'POST' })
	.validator(z.string().max(200).optional())
	.handler(({ data }) =>
		runPermittedAction(
			'security.notifications.acknowledge',
			'infrastructure.manage',
			async () => {
				await (await import('./server/security-notifications')).readSecurityNotifications(
					data,
				);
				return { ok: true };
			},
		),
	);

export const getSecurityAnalytics = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('security.analytics.read', 'infrastructure.read', async () =>
		(await import('./server/security-history')).securityAnalytics(),
	),
);
