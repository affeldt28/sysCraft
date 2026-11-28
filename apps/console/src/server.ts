import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server';

import { ensureWorker } from './lib/server/operations';

if (process.env.DATABASE_URL || process.env.SYSCRAFT_DEV_MANAGED === '1') ensureWorker();

export default { fetch: createStartHandler(defaultStreamHandler) };
