import { defineConfig } from '@playwright/test';
export default defineConfig({
	testDir: './e2e',
	workers: 1,
	fullyParallel: false,
	use: { baseURL: 'http://127.0.0.1:3011', trace: 'retain-on-failure' },
	webServer: {
		command: 'bun other/e2e-server.ts',
		url: 'http://127.0.0.1:3011/health',
		reuseExistingServer: false,
		timeout: 120000,
	},
	timeout: 120000,
});
