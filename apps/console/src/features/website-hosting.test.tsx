// @vitest-environment happy-dom
import { websiteCreateSchema } from '@syscraft/api-contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeProvider } from '@/lib/live-context';

const mocks = vi.hoisted(() => ({
	command: vi.fn(),
	addWebsite: vi.fn(),
	navigate: vi.fn(),
	site: {} as Record<string, unknown>,
	servers: [] as Array<{
		server: { id: string; name: string; hostname: string; isLocal?: boolean };
	}>,
}));
vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({ data: mocks.site, error: null }),
	mutateWebsite: mocks.command,
	getWebsites: async () => ({ data: [], error: null }),
	addWebsite: mocks.addWebsite,
}));
vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () => ({ data: { servers: mocks.servers }, error: null }),
}));
vi.mock('./docker-management', () => ({ OperationPanel: () => <p>Persisted operations</p> }));
vi.mock('./docker-logs', () => ({ DockerLogs: () => <p>Live logs</p> }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/components/shared/ui', () => ({
	Card: ({ title, children }: { title?: string; children: ReactNode }) => (
		<section>
			<h2>{title}</h2>
			{children}
		</section>
	),
	PageHeader: ({ title, children }: { title: string; children: ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{children}
		</header>
	),
	Tabs: () => null,
	NavLink: ({ children }: { children: ReactNode }) => <span>{children}</span>,
	Badge: ({ status }: { status: string }) => <span>{status}</span>,
	DataTable: () => null,
}));

import {
	CreateHostedWebsite,
	generateWordPressPassword,
	generateWordPressUsername,
	HostedWebsite,
	selectDefaultServerId,
} from './website-hosting';

it('shows GitHub deployment controls and queues a redeploy without WordPress actions', async () => {
	mocks.site.runtime = {
		...(mocks.site.runtime as object),
		type: 'github-static',
		github: {
			repository: 'owner/private-site',
			branch: 'main',
			root: '.',
			build_command: 'npm ci && npm run build',
			output: 'dist',
			auto_deploy: true,
		},
	};
	wrap('overview');
	fireEvent.click(await screen.findByRole('button', { name: 'Deploy latest commit' }));
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'redeploy',
		purgeData: false,
		purgeDatabase: false,
	});
	expect(screen.queryByText('WordPress administrator')).toBeNull();
});

const wrap = (tab: string) =>
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<HostedWebsite id="site" tab={tab} />
		</QueryClientProvider>,
	);
afterEach(cleanup);
beforeEach(() => {
	mocks.command.mockReset();
	mocks.command.mockResolvedValue({ data: { id: 'operation' }, error: null });
	mocks.addWebsite.mockReset();
	mocks.addWebsite.mockResolvedValue({ data: { id: 'new-site-id' }, error: null });
	mocks.navigate.mockReset();
	mocks.servers = [];
	mocks.site = {
		id: 'site',
		name: 'My website',
		primaryDomain: 'test.localhost',
		serverId: 'server',
		provisioningStatus: 'Succeeded',
		observedState: 'running',
		runtime: {
			type: 'wordpress',
			version_policy: 'stable',
			php: {
				version: '8.4',
				memory_mib: 128,
				upload_mib: 64,
				execution_seconds: 60,
				opcache: true,
			},
			cpu_cores: 1,
			memory_mib: 512,
			restart_policy: 'unless-stopped',
		},
		domains: [],
		observation: null,
		lastDeploymentAt: null,
	};
});
it('requires website-name confirmation and retains all data by default', async () => {
	wrap('settings');
	const remove = await screen.findByRole('button', { name: 'Remove website' });
	expect((remove as HTMLButtonElement).disabled).toBe(true);
	fireEvent.change(screen.getByLabelText('Type My website to remove this website'), {
		target: { value: 'My website' },
	});
	fireEvent.click(remove);
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'delete',
		purgeData: false,
		purgeDatabase: false,
	});
});
it('requires an explicit recovery acknowledgement before purging data', async () => {
	wrap('settings');
	await screen.findByRole('heading', { name: 'Remove website' });
	fireEvent.change(screen.getByLabelText('Type My website to remove this website'), {
		target: { value: 'My website' },
	});
	fireEvent.click(screen.getByLabelText('Permanently delete website files'));
	const remove = screen.getByRole('button', { name: 'Remove website' });
	expect((remove as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(screen.getByLabelText('I understand this cannot be recovered automatically.'));
	fireEvent.click(remove);
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'delete',
		purgeData: true,
		acknowledgeNoBackup: true,
	});
});
it('does not report an action as completed when it has only been queued', async () => {
	mocks.site.provisioningStatus = 'Running';
	wrap('overview');
	const stop = await screen.findByRole('button', { name: 'Stop' });
	expect((stop as HTMLButtonElement).disabled).toBe(true);
	expect(screen.getByText('Persisted operations')).toBeTruthy();
	expect(mocks.command).not.toHaveBeenCalled();
});

describe('CreateHostedWebsite defaults', () => {
	it('selects the local server by default even when remote servers appear first', () => {
		expect(
			selectDefaultServerId([
				{
					server: {
						id: 'remote-1',
						name: 'Edge EU',
						hostname: 'eu.example.com',
						isLocal: false,
					},
				},
				{
					server: {
						id: 'local-1',
						name: 'Primary',
						hostname: 'panel.example.com',
						isLocal: true,
					},
				},
			]),
		).toBe('local-1');

		expect(
			selectDefaultServerId([
				{ server: { id: 'remote-1', name: 'Edge EU', hostname: 'eu.example.com' } },
				{ server: { id: 'local-2', name: 'Local agent', hostname: 'syscraft.internal' } },
			]),
		).toBe('local-2');

		expect(
			selectDefaultServerId([
				{
					server: {
						id: 'only-1',
						name: 'VPS-1',
						hostname: 'vps.example.com',
						isLocal: false,
					},
				},
			]),
		).toBe('only-1');

		expect(
			selectDefaultServerId([
				{
					server: {
						id: 'remote-1',
						name: 'Edge EU',
						hostname: 'eu.example.com',
						isLocal: false,
					},
				},
				{
					server: {
						id: 'remote-2',
						name: 'Edge US',
						hostname: 'us.example.com',
						isLocal: false,
					},
				},
			]),
		).toBe('');
	});

	it('generates valid adm_ usernames and strong 24-character passwords', () => {
		const username = generateWordPressUsername();
		const password = generateWordPressPassword();
		expect(username).toMatch(/^adm_[a-z0-9]{5}$/);
		expect(password).toHaveLength(24);
		expect(password).toMatch(/[A-Z]/);
		expect(password).toMatch(/[a-z]/);
		expect(password).toMatch(/[2-9]/);
		expect(password).toMatch(/[!@#$%^&*()\-_=+]/);

		const parsed = websiteCreateSchema.safeParse({
			idempotencyKey: '11111111-1111-4111-8111-111111111111',
			name: 'wordpress-ab12c',
			title: 'WordPress AB12C',
			description: '',
			serverId: '22222222-2222-4222-8222-222222222222',
			hostname: 'site.localhost',
			runtime: {
				type: 'wordpress',
				version_policy: 'stable',
				php: {
					version: '8.4',
					memory_mib: 128,
					upload_mib: 64,
					execution_seconds: 60,
					opcache: true,
				},
				cpu_cores: 1,
				memory_mib: 512,
				restart_policy: 'unless-stopped',
			},
			adminUsername: username,
			adminEmail: 'owner@example.com',
			adminPassword: password,
			language: 'en_US',
		});
		expect(parsed.success).toBe(true);
	});

	it('prefills local server, random WordPress details, adm_ username, and user email', async () => {
		mocks.servers = [
			{
				server: {
					id: 'remote-1',
					name: 'Remote EU',
					hostname: 'eu.example.com',
					isLocal: false,
				},
			},
			{
				server: {
					id: 'local-1',
					name: 'Local host',
					hostname: 'local-host',
					isLocal: true,
				},
			},
		];

		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite />
			</RuntimeProvider>,
		);

		// Step 1 -> Step 2
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

		const nameInput = (await screen.findByLabelText('Website name')) as HTMLInputElement;
		const titleInput = screen.getByLabelText('Site title') as HTMLInputElement;
		expect(nameInput.value).toMatch(/^wordpress-[a-z0-9]{5}$/);
		expect(titleInput.value).toMatch(/^WordPress [A-Z0-9]{5}$/);
		await waitFor(() => expect(screen.getByText('Local host')).toBeTruthy());

		// Step 2 -> Step 3
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		fireEvent.change(screen.getByLabelText('Primary hostname'), {
			target: { value: 'quick-wp.localhost' },
		});

		// Step 3 -> Step 4
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		const adminUserInput = screen.getByLabelText('WordPress administrator') as HTMLInputElement;
		const adminEmailInput = screen.getByLabelText('Administrator email') as HTMLInputElement;
		const adminPassInput = screen.getByLabelText('Administrator password') as HTMLInputElement;

		expect(adminUserInput.value).toMatch(/^adm_[a-z0-9]{5}$/);
		expect(adminEmailInput.value).toBe('owner@example.com');
		expect(adminPassInput.type).toBe('password');
		const initialPassword = adminPassInput.value;
		expect(initialPassword).toHaveLength(24);

		fireEvent.click(screen.getByRole('button', { name: 'Show' }));
		expect(adminPassInput.type).toBe('text');
		expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
		const regeneratedPassword = adminPassInput.value;
		expect(regeneratedPassword).toHaveLength(24);
		expect(regeneratedPassword).not.toBe(initialPassword);

		// Step 4 -> Step 5 -> Step 6 -> Provision
		fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		fireEvent.submit(screen.getByRole('button', { name: 'Continue' }).closest('form')!);
		fireEvent.click(screen.getByRole('button', { name: 'Provision WordPress' }));

		await waitFor(() => expect(mocks.addWebsite).toHaveBeenCalledOnce());
		expect(mocks.addWebsite.mock.calls[0]?.[0].data).toMatchObject({
			name: nameInput.value,
			title: titleInput.value,
			serverId: 'local-1',
			hostname: 'quick-wp.localhost',
			adminUsername: adminUserInput.value,
			adminEmail: 'owner@example.com',
			adminPassword: regeneratedPassword,
		});
	});
});
