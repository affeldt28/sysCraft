import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { readAgentConfig } from './src/lib/agent-config.ts';

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, '../..', ''), ...process.env };
	if (env.FERRIX_AGENT_TOKEN) {
		const config = readAgentConfig(env);
		process.env.FERRIX_AGENT_URL = config.url.href;
		process.env.FERRIX_AGENT_TOKEN = config.token;
	}
	return {
		envDir: '../..',
		resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
		plugins: [tailwindcss(), tanstackStart(), react()],
	};
});
