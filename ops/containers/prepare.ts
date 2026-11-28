import { chmod, mkdir } from 'node:fs/promises';
import { prepareProduction } from '../production/config';

await mkdir('/srv/ferrix/agent/run', { recursive: true, mode: 0o700 });
await chmod('/srv/ferrix/agent/run', 0o700);
await prepareProduction(process.env);
