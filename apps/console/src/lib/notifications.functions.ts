import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

async function run<T>(operation: string, fn: (actor: string, requestId: string) => Promise<T>) {
	return (await import('./server/action')).run(operation, fn);
}

export const getNotifications = createServerFn({ method: 'GET' }).handler(() =>
	run('notifications.list', async () =>
		(await import('./server/notifications')).listNotifications(),
	),
);

export const markNotificationsRead = createServerFn({ method: 'POST' })
	.validator(z.uuid().optional())
	.handler(({ data }) =>
		run('notifications.read', async () =>
			(await import('./server/notifications')).markNotificationRead(data),
		),
	);
