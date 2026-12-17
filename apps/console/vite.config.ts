import { fileURLToPath } from 'node:url';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { paraglideSharedOptions } from './other/build-i18n';

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, '../..', ''), ...process.env };
	for (const [key, value] of Object.entries(env)) {
		if (
			(key.startsWith('SYSCRAFT_') ||
				['DATABASE_URL', 'BETTER_AUTH_URL', 'BETTER_AUTH_SECRET'].includes(key)) &&
			value !== undefined
		)
			process.env[key] = value;
	}
	const testRouteTree = env.SYSCRAFT_E2E_CACHE_DIR
		? fileURLToPath(new URL('./.tanstack/e2e/routeTree.gen.ts', import.meta.url))
		: undefined;
	return {
		envDir: '../..',
		cacheDir: env.SYSCRAFT_E2E_CACHE_DIR ?? 'node_modules/.vite',
		server: {
			fs: {
				deny: [
					'.env',
					'.env.*',
					'*.{crt,pem,key,p12,pfx,cer,der}',
					'.npmrc',
					'.yarnrc.yml',
					'**/.git/**',
					'**/.syscraft/**',
					'**/.sysCraft/**',
				],
			},
		},
		resolve: {
			alias: {
				'@': fileURLToPath(new URL('./src', import.meta.url)),
				...(testRouteTree ? { './routeTree.gen': testRouteTree } : {}),
			},
		},
		plugins: [
			paraglideVitePlugin({
				project: './project.inlang',
				outdir: './src/paraglide',
				...paraglideSharedOptions,
			}),
			tailwindcss(),
			tanstackStart(testRouteTree ? { router: { generatedRouteTree: testRouteTree } } : {}),
			react(),
		],
	};
});
