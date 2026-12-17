import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server';

import { ensureWorker } from './lib/server/operations';
import { paraglideMiddleware } from './paraglide/server';

if (process.env.DATABASE_URL || process.env.SYSCRAFT_DEV_MANAGED === '1') ensureWorker();

const startHandler = createStartHandler(defaultStreamHandler);

export default {
	fetch: (...args: Parameters<typeof startHandler>) =>
		paraglideMiddleware(args[0], () => startHandler(...args)),
};
