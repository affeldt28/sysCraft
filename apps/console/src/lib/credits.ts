import rawCredits from '../../../../contributors/credits.json';

export interface CreditsSummary {
	total_commits: number;
	human_commits: number;
	ai_assisted_commits: number;
	lines_added: number;
	lines_deleted: number;
	first_commit_date: string;
	last_commit_date: string;
	lines_included: boolean;
	github_enrichment: boolean;
}

export interface HumanCredit {
	id: string;
	display_name: string;
	github: string | null;
	url: string | null;
	role: string | null;
	verified: boolean;
	commit_count: number;
	first_commit_date: string;
	last_commit_date: string;
	lines_added: number;
	lines_deleted: number;
	percentage_share: number;
}

export interface ModelCredit {
	id: string;
	name: string;
	family: string;
	agent: string;
	commit_count: number;
	first_commit_date: string;
	last_commit_date: string;
	lines_added: number;
	lines_deleted: number;
	percentage_share: number;
	ai_share_percentage: number;
	sessions: number | null;
	turns: number | null;
	tokens: number | null;
}

export interface CreditsData {
	schema_version: number;
	summary: CreditsSummary;
	humans: HumanCredit[];
	models: ModelCredit[];
}

export const creditsData: CreditsData = rawCredits;

export function formatShare(value: number): string {
	return `${value.toFixed(1)}%`;
}

export function formatDateRange(first: string, last: string): string {
	if (!first && !last) return '—';
	if (!last || first === last) return first || last;
	return `${first} – ${last}`;
}
