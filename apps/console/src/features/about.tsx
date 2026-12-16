import { BrandLogo } from '@/components/brand-logo';
import { Card, Metric, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ExternalLink, Globe, Terminal } from '@/components/ui/icons';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { type BuildStats, buildStats, formatCount, formatSignedLines } from '@/lib/build-stats';
import { formatDateRange } from '@/lib/credits';

export const settingsTabs = [
	{ label: 'General', href: '/settings' },
	{ label: 'About', href: '/settings/about' },
	{ label: 'Credits & AI', href: '/settings/credits' },
];

export function AboutPage({ stats = buildStats }: { stats?: BuildStats }) {
	const totalTextLines = Math.max(1, stats.allTrackedText.totalLines);
	const { summary } = stats.credits;

	return (
		<>
			<PageHeader
				title="About SysCraft"
				description="Architecture overview and codebase footprint."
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
						<Button asChild variant="outline">
							<a href={stats.repositoryUrl} target="_blank" rel="noreferrer noopener">
								<Globe size={15} />
								<span>Source repository</span>
								<ExternalLink size={14} className="text-muted-foreground" />
							</a>
						</Button>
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
					label="Tracked files"
					value={formatCount(stats.allTrackedText.files)}
					detail={`${formatCount(stats.allTrackedText.totalLines)} lines across ${formatCount(stats.languages.length)} categories`}
				/>
				<Metric
					label="Git commits"
					value={formatCount(summary.total_commits)}
					detail={formatDateRange(summary.first_commit_date, summary.last_commit_date)}
				/>
				<Metric
					label="Diff volume"
					value={formatSignedLines(summary.lines_added, '+')}
					detail={`${formatSignedLines(summary.lines_deleted, '-')} deleted (excl. lockfiles)`}
				/>
			</div>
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
