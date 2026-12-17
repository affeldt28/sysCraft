import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { runPermittedAction } from './server-action';

export const getNotifications = createServerFn({ method: 'GET' }).handler(() =>
	runPermittedAction('notifications.list', 'infrastructure.read', async () =>
		(await import('./server/notifications')).listNotifications(),
	),
);

export const markNotificationsRead = createServerFn({ method: 'POST' })
	.validator(z.uuid().optional())
	.handler(({ data }) =>
		runPermittedAction('notifications.read', 'infrastructure.manage', async () =>
			(await import('./server/notifications')).markNotificationRead(data),
		),
	);
