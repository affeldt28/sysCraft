import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server';
import { readAgentConfig } from './lib/agent-config';

readAgentConfig(process.env);
export default { fetch: createStartHandler(defaultStreamHandler) };
