import { AiModelShareBreakdown } from '@/components/ai-model-share';
import { BrandLogo } from '@/components/brand-logo';
import { Card, Metric, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { ArrowRight, ExternalLink, Globe, Terminal, User } from '@/components/ui/icons';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import {
	type BuildStats,
	buildStats,
	formatCount,
	formatSignedLines,
	formatTokens,
} from '@/lib/build-stats';
import { formatDateRange, formatShare } from '@/lib/credits';

export const settingsTabs = [
	{ label: 'General', href: '/settings' },
	{ label: 'About', href: '/settings/about' },
	{ label: 'Credits & AI', href: '/settings/credits' },
];

export function AboutPage({ stats = buildStats }: { stats?: BuildStats }) {
	const totalTextLines = Math.max(1, stats.allTrackedText.totalLines);
	const { summary, humans, models } = stats.credits;
	const aiAssistedPercent =
		summary.total_commits > 0 ? (summary.ai_assisted_commits / summary.total_commits) * 100 : 0;

	return (
		<>
			<PageHeader
				title="About SysCraft"
				description="Architecture overview, codebase footprint, and AI model attribution."
			/>
			<Tabs items={settingsTabs} active="/settings/about" />
			<Card>
				<div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex min-w-0 flex-col gap-3">
						<BrandLogo />
						<p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
							Self-hosted control panel for websites, containers, databases and
							servers. Built openly with TypeScript, React, TanStack Start and a
							private Rust agent.
						</p>
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-center">
						<a
							href={stats.repositoryUrl}
							target="_blank"
							rel="noreferrer noopener"
							className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
						>
							<Globe size={15} />
							<span>Source repository</span>
							<ExternalLink size={14} className="text-muted-foreground" />
						</a>
					</div>
				</div>
			</Card>
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
				<Metric
					label="Source code"
					value={formatCount(stats.sourceCode.totalLines)}
					detail={`${formatCount(stats.productionCode.totalLines)} production · ${formatCount(stats.testCode.totalLines)} test files (${formatCount(stats.sourceCode.files)} files)`}
					icon={<Terminal size={15} />}
				/>
				<Metric
					label="Git commits"
					value={formatCount(summary.total_commits)}
					detail={`${formatSignedLines(summary.lines_added, '+')} / ${formatSignedLines(summary.lines_deleted, '-')} · ${formatDateRange(summary.first_commit_date, summary.last_commit_date)}`}
				/>
				<Metric
					label="Contributors & AI"
					value={`${formatCount(humans.length)} / ${formatCount(models.length)}`}
					detail={`${formatCount(humans.length)} human · ${formatCount(models.length)} models (${formatShare(aiAssistedPercent)} AI-assisted)`}
					icon={<User size={15} />}
				/>
				<Metric
					label="Recorded AI tokens"
					value={formatTokens(stats.totalTokens)}
					detail={`${formatCount(stats.totalSessions)} sessions · ${formatCount(stats.totalTurns)} turns`}
				/>
			</div>
			<AiModelShareBreakdown
				models={models}
				footer={
					<div className="flex justify-end border-t pt-3">
						<NavLink
							href="/settings/credits"
							className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-text hover:underline"
						>
							<span>View contributor &amp; AI attribution tables</span>
							<ArrowRight size={13} aria-hidden="true" />
						</NavLink>
					</div>
				}
			/>
			<Card
				title="Lines of code by language"
				description="Tracked repository files excluding lockfiles, generated files and binary assets."
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Category</TableHead>
							<TableHead scope="col" className="text-right">
								Files
							</TableHead>
							<TableHead scope="col" className="text-right">
								Total lines
							</TableHead>
							<TableHead scope="col" className="text-right">
								Non-blank
							</TableHead>
							<TableHead scope="col">Share</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{stats.languages.map((language) => {
							const share =
								Math.round((language.totalLines / totalTextLines) * 1000) / 10;
							return (
								<TableRow key={language.category}>
									<TableCell className="font-medium">
										{language.category}
									</TableCell>
									<TableCell className="text-right">
										{formatCount(language.files)}
									</TableCell>
									<TableCell className="text-right font-mono">
										{formatCount(language.totalLines)}
									</TableCell>
									<TableCell className="text-right font-mono text-muted-foreground">
										{formatCount(language.nonBlankLines)}
									</TableCell>
									<TableCell>
										<div className="flex min-w-[120px] items-center gap-3">
											<div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-muted">
												<div
													className="h-full rounded-sm bg-chart-1"
													style={{
														width: `${Math.max(1, Math.min(100, share))}%`,
													}}
												/>
											</div>
											<span className="w-11 text-right text-xs text-muted-foreground">
												{share.toFixed(1)}%
											</span>
										</div>
									</TableCell>
								</TableRow>
							);
						})}
						<TableRow className="bg-muted/35 font-semibold">
							<TableCell>Source code total</TableCell>
							<TableCell className="text-right">
								{formatCount(stats.sourceCode.files)}
							</TableCell>
							<TableCell className="text-right font-mono">
								{formatCount(stats.sourceCode.totalLines)}
							</TableCell>
							<TableCell className="text-right font-mono">
								{formatCount(stats.sourceCode.nonBlankLines)}
							</TableCell>
							<TableCell className="text-xs text-muted-foreground">
								{((stats.sourceCode.totalLines / totalTextLines) * 100).toFixed(1)}%
							</TableCell>
						</TableRow>
						<TableRow className="bg-muted/35 font-semibold">
							<TableCell>All tracked text</TableCell>
							<TableCell className="text-right">
								{formatCount(stats.allTrackedText.files)}
							</TableCell>
							<TableCell className="text-right font-mono">
								{formatCount(stats.allTrackedText.totalLines)}
							</TableCell>
							<TableCell className="text-right font-mono">
								{formatCount(stats.allTrackedText.nonBlankLines)}
							</TableCell>
							<TableCell className="text-xs text-muted-foreground">100.0%</TableCell>
						</TableRow>
					</TableBody>
				</Table>
			</Card>
		</>
	);
}
