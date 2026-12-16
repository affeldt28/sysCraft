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

export interface BuildStats {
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

const integerFormatter = new Intl.NumberFormat('en-US');

export function formatCount(value: number): string {
	return integerFormatter.format(value);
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
