import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server';
import { readAgentConfig } from './lib/agent-config';

if (process.env.FERRIX_AGENT_TOKEN) readAgentConfig(process.env);
export default { fetch: createStartHandler(defaultStreamHandler) };
