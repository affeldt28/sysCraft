import { getLocale } from '@/paraglide/runtime';
import generatedStats from './build-stats.generated.json';
import type { CreditsData } from './credits';

export interface CodeSliceStats {
	files: number;
	totalLines: number;
	nonBlankLines: number;
}

export interface LanguageStats extends CodeSliceStats {
	category: string;
	isSource: boolean;
}

export interface ContributorStats {
	name: string;
	commits: number;
	linesAdded: number;
	linesRemoved: number;
	profileUrl: string | null;
}

export interface ModelStats {
	id: string;
	name: string;
	agent: string;
	commits: number;
	linesAdded: number;
	linesRemoved: number;
	sessions: number | null;
	turns: number | null;
	tokens: number | null;
}

export const components = [
	{
		id: 'agent',
		name: 'Agent',
		description:
			'Runs operations on the host, manages Docker containers and reports server health.',
	},
	{
		id: 'console',
		name: 'Console',
		description:
			'Provides the web interface for managing sites, servers and users. Checks permissions before sending requests to the Agent.',
	},
	{
		id: 'core',
		name: 'Core',
		description:
			'Defines the fields in Agent status responses and how configuration errors are reported.',
	},
	{
		id: 'database',
		name: 'Database',
		description:
			'Creates and monitors MariaDB and PostgreSQL databases, manages permissions and handles backups.',
	},
] as const;

export interface BuildStats {
	components: Record<(typeof components)[number]['id'], CodeSliceStats>;
	repositoryUrl: string;
	totalCommits: number;
	totalLinesAdded: number;
	totalLinesRemoved: number;
	totalTokens: number;
	totalSessions: number;
	totalTurns: number;
	sourceCode: CodeSliceStats;
	productionCode: CodeSliceStats;
	testCode: CodeSliceStats;
	allTrackedText: CodeSliceStats;
	languages: LanguageStats[];
	contributors: ContributorStats[];
	models: ModelStats[];
	credits: CreditsData;
}

export const buildStats: BuildStats = generatedStats;

export function formatCount(value: number): string {
	return new Intl.NumberFormat(getLocale()).format(value);
}

export function formatSignedLines(value: number, sign: '+' | '-'): string {
	return `${sign}${formatCount(Math.abs(value))}`;
}

export function formatTokens(tokens: number | null): string {
	if (tokens === null) return '—';
	if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
	if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
	return formatCount(tokens);
}

export function contributorInitials(name: string): string {
	const parts = name
		.trim()
		.split(/[\s._-]+/)
		.filter(Boolean);
	if (parts.length >= 2) {
		return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
	}
	return name.trim().slice(0, 2).toUpperCase() || '?';
}
