import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server';

import { ensureWorker } from './lib/server/operations';

if (
	process.env.FERRIX_MODE !== 'demo' &&
	(process.env.DATABASE_URL || process.env.FERRIX_DEV_MANAGED === '1')
)
	ensureWorker();

export default { fetch: createStartHandler(defaultStreamHandler) };
