import { chmod, mkdir } from 'node:fs/promises';
import { prepareProduction } from '../production/config';

await mkdir('/run/syscraft', { recursive: true, mode: 0o700 });
await chmod('/run/syscraft', 0o700);
await prepareProduction(process.env);
