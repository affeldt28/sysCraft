// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	list: {
		website_id: 'site-1',
		path: '',
		truncated: false,
		entries: [
			{
				name: 'wp-content',
				path: 'wp-content',
				kind: 'directory' as const,
				size: 0,
				modified_at: 1700000000,
				etag: null,
				writable: true,
				sensitive: false,
			},
			{
				name: 'wp-config.php',
				path: 'wp-config.php',
				kind: 'file' as const,
				size: 1024,
				modified_at: 1700000000,
				etag: '1024:1700000000:0',
				writable: true,
				sensitive: true,
			},
		],
	},
	read: vi.fn(),
	mutate: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({
		to,
		children,
		activeOptions: _activeOptions,
		activeProps: _activeProps,
		...rest
	}: {
		to: string;
		children: ReactNode;
		activeOptions?: unknown;
		activeProps?: unknown;
	}) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
}));

vi.mock('@/lib/website-files.functions', () => ({
	getWebsiteFiles: async () => ({ data: mocks.list, error: null }),
	readWebsiteFile: mocks.read,
	mutateWebsiteFile: mocks.mutate,
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({
		data: {
			id: 'site-1',
			name: 'wp-site',
			primaryDomain: 'wp.example.com',
			type: 'wordpress',
			runtime: { type: 'wordpress' },
		},
		error: null,
	}),
}));

import { WebsiteFilesTab } from './website-files';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

describe('Restricted website files UI', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('creates folders and guards sensitive config file editing behind explicit confirmation', async () => {
		mocks.mutate.mockResolvedValue({
			data: {
				name: 'uploads',
				path: 'uploads',
				kind: 'directory',
				size: 0,
				modified_at: 1700000000,
				etag: null,
				writable: true,
				sensitive: false,
			},
			error: null,
		});
		mocks.read.mockResolvedValue({
			data: {
				website_id: 'site-1',
				path: 'wp-config.php',
				encoding: 'utf-8',
				content: '<?php define("DB_NAME", "wp");',
				size: 30,
				etag: '30:1700000000:0',
				sensitive: true,
			},
			error: null,
		});

		renderWithQuery(<WebsiteFilesTab id="site-1" />);

		await waitFor(() => {
			expect(screen.getByText('wp-content/')).toBeTruthy();
			expect(screen.getByText('wp-config.php')).toBeTruthy();
		});

		fireEvent.change(screen.getByLabelText('New folder name'), {
			target: { value: 'uploads' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
		await waitFor(() => {
			expect(mocks.mutate).toHaveBeenCalledWith({
				data: { websiteId: 'site-1', action: 'mkdir', path: 'uploads' },
			});
		});

		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		await waitFor(() => {
			expect(screen.getByText(/Confirm modifying protected configuration file/)).toBeTruthy();
		});

		const saveBtn = screen.getByRole('button', { name: 'Save file' }) as HTMLButtonElement;
		expect(saveBtn.disabled).toBe(true);
		fireEvent.click(screen.getByRole('checkbox'));
		expect(saveBtn.disabled).toBe(false);
		fireEvent.click(saveBtn);

		await waitFor(() => {
			expect(mocks.mutate).toHaveBeenCalledWith({
				data: expect.objectContaining({
					websiteId: 'site-1',
					action: 'write_text',
					path: 'wp-config.php',
					allowSensitiveConfig: true,
				}),
			});
		});
	});

	it('provides keyboard upload button and guards unsaved editor changes before closing', async () => {
		mocks.mutate.mockResolvedValue({ data: { ok: true }, error: null });
		mocks.read.mockResolvedValue({
			data: {
				website_id: 'site-1',
				path: 'wp-config.php',
				encoding: 'utf-8',
				content: 'initial',
				size: 7,
				etag: '7:1700000000:0',
				sensitive: false,
			},
			error: null,
		});

		renderWithQuery(<WebsiteFilesTab id="site-1" />);
		await screen.findByText('wp-config.php');

		const uploadBtn = screen.getByRole('button', { name: 'Upload file' });
		expect(uploadBtn.tagName).toBe('BUTTON');

		fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
		const editor = await screen.findByLabelText('File content (UTF-8)');
		fireEvent.change(editor, { target: { value: 'edited content' } });
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(await screen.findByRole('button', { name: 'Discard unsaved changes' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
		expect(screen.getByLabelText('File content (UTF-8)')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
		expect(screen.queryByLabelText('File content (UTF-8)')).toBeNull();
	});
});
