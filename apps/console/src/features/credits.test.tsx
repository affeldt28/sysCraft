// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStats, components, formatCount } from '@/lib/build-stats';
import type { CreditsData } from '@/lib/credits';
import { CreditsPage } from './credits';

afterEach(cleanup);

function renderCredits(credits?: CreditsData) {
	const root = createRootRoute({ component: Outlet });
	const settings = createRoute({
		getParentRoute: () => root,
		path: '/settings',
		component: () => <div>General settings</div>,
	});
	const about = createRoute({
		getParentRoute: () => root,
		path: '/settings/about',
		component: () => <div>About SysCraft</div>,
	});
	const creditsRoute = createRoute({
		getParentRoute: () => root,
		path: '/settings/credits',
		component: () => <CreditsPage credits={credits} />,
	});
	const router = createRouter({
		routeTree: root.addChildren([settings, about, creditsRoute]),
		history: createMemoryHistory({ initialEntries: ['/settings/credits'] }),
	});
	render(<RouterProvider router={router} />);
}

describe('CreditsPage', () => {
	it('renders bundled human contributors and AI model attribution in sync with buildStats', async () => {
		renderCredits();
		expect(await screen.findByRole('heading', { name: 'Credits & AI Models' })).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'AI model share breakdown' })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'AI models' })).toBeNull();
		expect(screen.getByText('Recorded AI tokens')).toBeTruthy();
		expect(screen.queryByText(/human-authored commits/i)).toBeNull();
		expect(screen.getByText('Lines of code')).toBeTruthy();
		expect(screen.getByText('Tracked files')).toBeTruthy();
		expect(screen.queryByText('Diff volume')).toBeNull();
		expect(screen.getByRole('heading', { name: 'Lines of code by language' })).toBeTruthy();
		for (const { id, name } of components) {
			const counts = buildStats.components[id];
			expect(counts.files).toBeGreaterThan(0);
			const row = screen.getByRole('row', { name: new RegExp(`^${name} `) });
			expect(
				within(row)
					.getAllByRole('cell')
					.map((cell) => cell.textContent),
			).toEqual([
				name,
				formatCount(counts.files),
				formatCount(counts.totalLines),
				formatCount(counts.nonBlankLines),
			]);
		}
		expect(screen.getByText('TypeScript / TSX')).toBeTruthy();
		expect(screen.getByText('Rust')).toBeTruthy();
		expect(screen.getByText('affeldt28')).toBeTruthy();
		expect(screen.getAllByText('GPT-6.2-Sol').length).toBeGreaterThan(0);
		expect(screen.getAllByText('GPT-6.1-Sol').length).toBeGreaterThan(0);
		expect(screen.getAllByText('Gemini 4 Neon').length).toBeGreaterThan(0);
		expect(
			screen.getByRole('link', { name: 'Credits & AI' }).getAttribute('aria-current'),
		).toBe('page');
	});

	it('displays verified badge and role for verified contributors only', async () => {
		const sample: CreditsData = {
			schema_version: 1,
			summary: {
				total_commits: 10,
				human_commits: 10,
				ai_assisted_commits: 8,
				lines_added: 500,
				lines_deleted: 100,
				first_commit_date: '2026-01-01',
				last_commit_date: '2026-02-01',
				lines_included: true,
				github_enrichment: false,
			},
			humans: [
				{
					id: 'alice',
					display_name: 'Alice Maintainer',
					github: 'alice',
					url: 'https://github.com/alice',
					role: 'Maintainer',
					verified: true,
					commit_count: 7,
					first_commit_date: '2026-01-01',
					last_commit_date: '2026-02-01',
					lines_added: 350,
					lines_deleted: 60,
					percentage_share: 70,
				},
				{
					id: 'bob',
					display_name: 'Bob',
					github: null,
					url: null,
					role: null,
					verified: false,
					commit_count: 3,
					first_commit_date: '2026-01-10',
					last_commit_date: '2026-01-20',
					lines_added: 150,
					lines_deleted: 40,
					percentage_share: 30,
				},
			],
			models: [
				{
					id: 'gpt-6.2-sol',
					name: 'GPT-6.2-Sol',
					family: 'GPT / Codex',
					agent: 'OpenAI Codex',
					commit_count: 8,
					first_commit_date: '2026-01-01',
					last_commit_date: '2026-02-01',
					lines_added: 400,
					lines_deleted: 80,
					percentage_share: 80,
					ai_share_percentage: 100,
					sessions: null,
					turns: null,
					tokens: null,
				},
			],
		};

		renderCredits(sample);
		expect(await screen.findByText('Alice Maintainer')).toBeTruthy();
		expect(screen.queryAllByRole('columnheader', { name: 'Active' })).toHaveLength(0);
		expect(screen.queryAllByText(/2026-01-/)).toHaveLength(0);
		expect(screen.getByText('Maintainer')).toBeTruthy();
		expect(screen.getAllByText('Verified')).toHaveLength(1);
		expect(screen.getByText('Bob')).toBeTruthy();
		const aiCard = screen
			.getByRole('heading', { name: 'AI model share breakdown' })
			.closest('[data-slot="card"]');
		expect(aiCard).toBeTruthy();
		const aiScope = within(aiCard as HTMLElement);
		expect(aiScope.getByText('GPT / Codex')).toBeTruthy();
		expect(aiScope.getAllByText('100.0%')).toHaveLength(2);
		expect(aiScope.queryByText('80.0%')).toBeNull();
		expect(screen.getByText('+500 / -100 lines')).toBeTruthy();
		expect(screen.getByText('2 human-only commits (20.0%)')).toBeTruthy();
		expect(screen.getByText('8 AI-assisted commits (80.0%)')).toBeTruthy();
		expect(screen.queryByText(/verified in Git history/i)).toBeNull();
		expect(screen.queryByText(/human-authored commits/i)).toBeNull();
		expect(screen.getByText('No session logs recorded')).toBeTruthy();
	});
});
