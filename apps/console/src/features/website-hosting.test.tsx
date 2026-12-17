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
	createProject: vi.fn(),
	github: { configured: false, slug: '', installations: [] as { id: number; account: string }[] },
	navigate: vi.fn(),
	site: {} as Record<string, unknown>,
	defaultDomain: '',
	defaultPhpVersion: '8.4' as '8.3' | '8.4',
	databaseInstances: [] as Array<{
		id: string;
		name: string;
		engine: string;
		version: string;
		purpose: string;
		serverId: string;
		observedState: string;
	}>,
	projects: [] as Array<{
		id: string;
		name: string;
		slug: string;
		description: string;
		serverId: string;
		defaultPhpVersion?: '8.3' | '8.4';
		status: 'active' | 'suspended';
		domainCount: number;
		createdAt: string;
		updatedAt: string;
		websites: unknown[];
	}>,
	servers: [] as Array<{
		server: {
			id: string;
			name: string;
			hostname: string;
			status?: string;
			isLocal?: boolean;
			transportMode?: string;
		};
	}>,
	getInfrastructureImpl: null as null | (() => Promise<{ data: unknown; error: null }>),
}));
vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({ data: mocks.site, error: null }),
	mutateWebsite: mocks.command,
	getWebsites: async () => ({ data: [], error: null }),
	addWebsite: mocks.addWebsite,
}));
vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () =>
		mocks.getInfrastructureImpl
			? mocks.getInfrastructureImpl()
			: { data: { servers: mocks.servers }, error: null },
	getPreferences: async () => ({
		data: {
			appName: 'SysCraft',
			defaultDomain: mocks.defaultDomain,
			defaultPhpVersion: mocks.defaultPhpVersion,
			endpoints: [],
		},
		error: null,
	}),
}));
vi.mock('@/lib/github.functions', () => ({
	getGithub: async () => ({
		data: mocks.github,
		error: null,
	}),
	getGithubRepositories: async () => ({ data: [], error: null }),
	createGithubApp: vi.fn(),
	installGithubApp: vi.fn(),
}));
vi.mock('@/lib/databases.functions', () => ({
	getDatabaseInstances: async () => ({ data: mocks.databaseInstances, error: null }),
}));
vi.mock('@/lib/projects.functions', () => ({
	createProject: mocks.createProject,
	getProjects: async () => ({ data: mocks.projects, error: null }),
}));
vi.mock('./docker-management', () => ({ OperationPanel: () => <p>Persisted operations</p> }));
vi.mock('./docker-logs', () => ({ DockerLogs: () => <p>Live logs</p> }));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => mocks.navigate,
	Link: ({
		to,
		search,
		children,
	}: {
		to: string;
		search: Record<string, string>;
		children: ReactNode;
	}) => {
		const query = new URLSearchParams(search).toString();
		return <a href={query ? `${to}?${query}` : to}>{children}</a>;
	},
}));
vi.mock('@/components/shared/ui', async (original) => ({
	...(await original<typeof import('@/components/shared/ui')>()),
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
	NavLink: ({
		children,
		href,
		...props
	}: {
		children: ReactNode;
		href?: string;
	} & Record<string, unknown>) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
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
	mocks.createProject.mockReset();
	mocks.github = { configured: false, slug: '', installations: [] };
	mocks.servers = [];
	mocks.defaultDomain = '';
	mocks.defaultPhpVersion = '8.4';
	mocks.databaseInstances = [];
	mocks.projects = [];
	mocks.getInfrastructureImpl = null;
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
						id: 'remote-1',
						name: 'Edge EU',
						hostname: 'eu.example.com',
						transportMode: 'outbound',
					},
				},
				{
					server: {
						id: 'static-1',
						name: 'Primary Panel Host',
						hostname: 'panel.example.com',
						transportMode: 'static',
					},
				},
			]),
		).toBe('static-1');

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

	it('prefills local server, random WordPress details, adm_ username, and user email on single-page Plesk setup', async () => {
		mocks.projects = [
			{
				id: 'php-project',
				name: 'PHP project',
				slug: 'php-project',
				description: '',
				serverId: 'local-1',
				defaultPhpVersion: '8.3',
				status: 'active',
				domainCount: 0,
				createdAt: '',
				updatedAt: '',
				websites: [],
			},
		];

		mocks.servers = [
			{
				server: {
					id: 'remote-1',
					name: 'Remote EU',
					hostname: 'eu.example.com',
					status: 'Connected',
					isLocal: false,
				},
			},
			{
				server: {
					id: 'local-1',
					name: 'Local host',
					hostname: 'local-host',
					status: 'Connected',
					isLocal: true,
				},
			},
		];

		mocks.databaseInstances = [
			{
				id: 'db-primary',
				name: 'Default MariaDB',
				engine: 'mariadb',
				version: '11.8',
				purpose: 'hosting',
				serverId: 'local-1',
				observedState: 'ready',
			},
			{
				id: 'db-secondary',
				name: 'Customer MariaDB',
				engine: 'mariadb',
				version: '11.8',
				purpose: 'hosting',
				serverId: 'local-1',
				observedState: 'ready',
			},
		];

		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialType="wordpress" initialProjectId="php-project" />
			</RuntimeProvider>,
		);

		const nameInput = (await screen.findByLabelText('Website name')) as HTMLInputElement;
		const titleInput = screen.getByLabelText('Site title') as HTMLInputElement;
		expect(nameInput.value).toMatch(/^wordpress-[a-z0-9]{5}$/);
		expect(titleInput.value).toMatch(/^WordPress [A-Z0-9]{5}$/);
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Server' }).textContent).toContain(
				'Local host',
			),
		);
		expect(screen.getAllByText('Local').length).toBeGreaterThanOrEqual(1);

		const dbCombobox = screen.getByRole('combobox', { name: 'Database instance' });
		await waitFor(() => expect(dbCombobox.textContent).toContain('Default MariaDB'));
		fireEvent.click(dbCombobox);
		fireEvent.click(await screen.findByRole('option', { name: /Customer MariaDB/i }));
		expect(dbCombobox.textContent).toContain('Customer MariaDB');

		// 1-click local domain helper populates Primary hostname from generated slug.
		fireEvent.click(screen.getByRole('button', { name: `Use ${nameInput.value}.localhost` }));
		expect((screen.getByLabelText('Primary hostname') as HTMLInputElement).value).toBe(
			`${nameInput.value}.localhost`,
		);
		fireEvent.change(screen.getByLabelText('Primary hostname'), {
			target: { value: 'quick-wp.localhost' },
		});

		const adminUserInput = screen.getByLabelText('WordPress administrator') as HTMLInputElement;
		const adminEmailInput = screen.getByLabelText('Administrator email') as HTMLInputElement;
		const adminPassInput = screen.getByLabelText('Administrator password') as HTMLInputElement;

		expect(adminUserInput.value).toMatch(/^adm_[a-z0-9]{5}$/);
		expect(adminEmailInput.value).toBe('owner@example.com');
		expect(adminPassInput.type).toBe('password');
		const initialPassword = adminPassInput.value;
		expect(initialPassword).toHaveLength(24);

		const passwordField = screen.getByTestId('wp-password-field');
		const showBtn = screen.getByRole('button', { name: 'Show password' });
		const copyBtn = screen.getByRole('button', { name: 'Copy password' });
		const regenBtn = screen.getByRole('button', { name: 'Regenerate password' });
		expect(passwordField.contains(showBtn)).toBe(true);
		expect(passwordField.contains(copyBtn)).toBe(true);
		expect(passwordField.contains(regenBtn)).toBe(true);

		fireEvent.click(showBtn);
		expect(adminPassInput.type).toBe('text');
		expect(screen.getByRole('button', { name: 'Hide password' })).toBeTruthy();

		fireEvent.click(regenBtn);
		const regeneratedPassword = adminPassInput.value;
		expect(regeneratedPassword).toHaveLength(24);
		expect(regeneratedPassword).not.toBe(initialPassword);

		// Expand collapsed Hosting & PHP settings accordion.
		const customizeResources = screen.getByRole('button', { name: /Customize/i });
		expect(customizeResources.getAttribute('aria-expanded')).toBe('false');
		fireEvent.click(customizeResources);
		expect(screen.getByLabelText('PHP memory (MiB)')).toBeTruthy();
		const php = screen.getByRole('combobox', { name: 'PHP version' });
		await waitFor(() => expect(php.textContent).toContain('PHP 8.3'));
		const override = { name: 'Overrides the project PHP default' };
		expect(screen.queryByRole('img', override)).toBeNull();
		fireEvent.click(php);
		fireEvent.click(await screen.findByRole('option', { name: 'PHP 8.4' }));
		expect(screen.getByRole('img', override)).toBeTruthy();

		// Provision directly from single-page form.
		fireEvent.submit(
			screen.getByRole('button', { name: 'Provision WordPress' }).closest('form')!,
		);

		await waitFor(() => expect(mocks.addWebsite).toHaveBeenCalledOnce());
		expect(mocks.addWebsite.mock.calls[0]?.[0].data).toMatchObject({
			name: nameInput.value,
			title: titleInput.value,
			serverId: 'local-1',
			databaseInstanceId: 'db-secondary',
			hostname: 'quick-wp.localhost',
			adminUsername: adminUserInput.value,
			adminEmail: 'owner@example.com',
			adminPassword: regeneratedPassword,
			runtime: { php: { version: '8.4' } },
		});
	});

	it('renders a 1-click icon card grid instead of a dropdown and routes selected options', async () => {
		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite />
			</RuntimeProvider>,
		);

		expect(screen.getByRole('heading', { name: 'Add a website' })).toBeTruthy();
		expect(screen.queryByRole('combobox', { name: 'Website type' })).toBeNull();

		for (const [label, path] of [
			[/WordPress/i, '/websites/new/wordpress'],
			[/Default Nginx site/i, '/websites/new/nginx'],
			[/GitHub · Static build/i, '/websites/new/github-static'],
			[/GitHub · Docker Compose/i, '/websites/new/github-compose'],
			[/Git Repository/i, '/websites/new/deployments'],
		] as const) {
			expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(path);
		}
	});

	it('sets up GitHub from the deployment page and selects an inline project without submitting the website', async () => {
		mocks.servers = [
			{ server: { id: 'local-1', name: 'Local host', hostname: 'localhost', isLocal: true } },
		];
		const project = {
			id: 'new-project',
			name: 'Deployment project',
			slug: 'deployment-project',
			description: '',
			serverId: 'local-1',
			status: 'active' as const,
			domainCount: 0,
			createdAt: '',
			updatedAt: '',
			websites: [],
		};
		mocks.createProject.mockImplementation(async () => {
			mocks.projects = [project];
			return { data: project, error: null };
		});
		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialType="github-compose" />
			</RuntimeProvider>,
		);

		expect(await screen.findByRole('button', { name: 'Create GitHub App' })).toBeTruthy();
		mocks.github = { configured: true, slug: 'fixture', installations: [] };
		fireEvent.click(screen.getByRole('button', { name: 'Refresh GitHub connection' }));
		const install = await screen.findByRole('link', {
			name: 'Install or manage repository access',
		});
		expect(install.getAttribute('href')).toBe(
			'https://github.com/apps/fixture/installations/new',
		);
		expect(install.getAttribute('target')).toBe('_blank');
		mocks.github = { ...mocks.github, installations: [{ id: 1, account: 'owner' }] };
		fireEvent.click(screen.getByRole('button', { name: 'Refresh GitHub connection' }));
		await screen.findByRole('combobox', { name: 'GitHub account' });

		fireEvent.click(screen.getByRole('button', { name: 'New project' }));
		fireEvent.change(await screen.findByLabelText('Project name'), {
			target: { value: project.name },
		});
		fireEvent.submit(screen.getByRole('button', { name: 'Create project' }).closest('form')!);
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Project' }).textContent).toContain(
				project.name,
			),
		);
		expect(mocks.createProject).toHaveBeenCalledWith({
			data: { name: project.name, description: '', serverId: 'local-1' },
		});
		expect(mocks.addWebsite).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'All website types' }));
		expect(mocks.navigate).toHaveBeenLastCalledWith({
			to: '/websites/new',
			search: { projectId: project.id },
		});
	});

	it('auto-selects local server even when servers finish loading after editing fields', async () => {
		let resolveHosts!: (value: { data: unknown; error: null }) => void;
		mocks.getInfrastructureImpl = () =>
			new Promise((resolve) => {
				resolveHosts = resolve;
			});

		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialType="wordpress" />
			</RuntimeProvider>,
		);

		const nameInput = (await screen.findByLabelText('Website name')) as HTMLInputElement;
		fireEvent.change(nameInput, { target: { value: 'custom-site' } });

		resolveHosts({
			data: {
				servers: [
					{
						server: {
							id: 'remote-eu',
							name: 'Remote EU',
							hostname: 'eu.example.com',
							status: 'Connected',
							isLocal: false,
							transportMode: 'outbound',
						},
					},
					{
						server: {
							id: 'local-panel',
							name: 'Panel Host',
							hostname: 'panel.example.com',
							status: 'Connected',
							isLocal: true,
							transportMode: 'static',
						},
					},
				],
			},
			error: null,
		});

		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Server' }).textContent).toContain(
				'Panel Host',
			),
		);
	});

	it('generates nginx-specific site names without wordpress and uses configured defaultDomain hostnames', async () => {
		mocks.defaultDomain = 'mydomain.com';
		mocks.servers = [
			{
				server: {
					id: 'local-1',
					name: 'Local host',
					hostname: 'local-host',
					status: 'Connected',
					isLocal: true,
				},
			},
		];

		render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialType="default-nginx" />
			</RuntimeProvider>,
		);

		const nameInput = (await screen.findByLabelText('Website name')) as HTMLInputElement;
		const titleInput = screen.getByLabelText('Site title') as HTMLInputElement;
		const hostnameInput = screen.getByLabelText('Primary hostname') as HTMLInputElement;

		expect(nameInput.value).toMatch(/^nginx-[a-z0-9]{5}$/);
		expect(nameInput.value.toLowerCase()).not.toContain('wordpress');
		expect(titleInput.value).toMatch(/^Nginx [A-Z0-9]{5}$/);
		expect(titleInput.value.toLowerCase()).not.toContain('wordpress');

		await waitFor(() => expect(hostnameInput.value).toMatch(/^[a-z0-9]{6}\.mydomain\.com$/));
		const firstGeneratedHost = hostnameInput.value;

		fireEvent.click(screen.getByRole('button', { name: 'New subdomain' }));
		expect(hostnameInput.value).toMatch(/^[a-z0-9]{6}\.mydomain\.com$/);
		expect(hostnameInput.value).not.toBe(firstGeneratedHost);

		fireEvent.click(screen.getByRole('button', { name: /Regenerate name & title/i }));
		expect(nameInput.value).toMatch(/^nginx-[a-z0-9]{5}$/);
		expect(nameInput.value.toLowerCase()).not.toContain('wordpress');
	});

	it('prefills projectId and carries it into deployments and website forms', async () => {
		mocks.projects = [
			{
				id: 'proj-42',
				name: 'Client Portal',
				slug: 'client-portal',
				description: '',
				serverId: 'local-1',
				status: 'active',
				domainCount: 0,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
				websites: [],
			},
		];

		const { rerender } = render(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialProjectId="proj-42" />
			</RuntimeProvider>,
		);

		expect(screen.getByRole('link', { name: /Git Repository/i }).getAttribute('href')).toBe(
			'/websites/new/deployments?projectId=proj-42',
		);

		rerender(
			<RuntimeProvider
				value={{ user: { id: 'u1', name: 'Owner', email: 'owner@example.com' } }}
			>
				<CreateHostedWebsite initialType="default-nginx" initialProjectId="proj-42" />
			</RuntimeProvider>,
		);
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Project' }).textContent).toContain(
				'Client Portal',
			),
		);
	});
});
