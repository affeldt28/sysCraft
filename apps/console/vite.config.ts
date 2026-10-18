import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, '../..', ''), ...process.env };
	for (const [key, value] of Object.entries(env)) {
		if (
			(key.startsWith('FERRIX_') ||
				['DATABASE_URL', 'BETTER_AUTH_URL', 'BETTER_AUTH_SECRET'].includes(key)) &&
			value !== undefined
		)
			process.env[key] = value;
	}
	return {
		envDir: '../..',
		cacheDir: env.FERRIX_E2E_CACHE_DIR ?? 'node_modules/.vite',
		server: {
			fs: {
				deny: [
					'.env',
					'.env.*',
					'*.{crt,pem,key,p12,pfx,cer,der}',
					'.npmrc',
					'.yarnrc.yml',
					'**/.git/**',
					'**/.ferrix/**',
				],
			},
		},
		resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
		plugins: [tailwindcss(), tanstackStart(), react()],
	};
});
