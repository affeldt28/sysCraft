import { AiModelShareBreakdown } from '@/components/ai-model-share';
import { Card, Metric, PageHeader, Tabs } from '@/components/shared/ui';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Activity, ExternalLink, ShieldCheck, Terminal, User } from '@/components/ui/icons';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { settingsTabs } from '@/features/about';
import {
	type BuildStats,
	buildStats,
	contributorInitials,
	formatCount,
	formatSignedLines,
	formatTokens,
} from '@/lib/build-stats';
import { type CreditsData, creditsData, formatDateRange, formatShare } from '@/lib/credits';

export function CreditsPage({
	credits = creditsData,
	stats = buildStats,
}: {
	credits?: CreditsData;
	stats?: BuildStats;
}) {
	const { summary, humans, models } = credits;
	const totalTextLines = Math.max(1, stats.allTrackedText.totalLines);
	const aiAssistedPercent =
		summary.total_commits > 0 ? (summary.ai_assisted_commits / summary.total_commits) * 100 : 0;
	const hasRecordedUsage = models.some(
		(model) => model.tokens !== null || model.sessions !== null || model.turns !== null,
	);
	const totalTokens = models.reduce((sum, model) => sum + (model.tokens ?? 0), 0);
	const totalSessions = models.reduce((sum, model) => sum + (model.sessions ?? 0), 0);
	const totalTurns = models.reduce((sum, model) => sum + (model.turns ?? 0), 0);

	return (
		<>
			<PageHeader
				title="Credits & AI Models"
				description="Human contributors, AI coding models, and codebase footprint from repository Git history."
			/>
			<Tabs items={settingsTabs} active="/settings/credits" />
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
				<Metric
					label="Total commits"
					value={formatCount(summary.total_commits)}
					detail={formatDateRange(summary.first_commit_date, summary.last_commit_date)}
					icon={<Activity size={15} />}
				/>
				<Metric
					label="Human contributors"
					value={formatCount(humans.length)}
					detail={`${formatCount(summary.human_commits)} human-authored commits`}
					icon={<User size={15} />}
				/>
				<Metric
					label="AI models"
					value={formatCount(models.length)}
					detail={`${formatCount(summary.ai_assisted_commits)} attributed commits (${formatShare(aiAssistedPercent)})`}
					icon={<Terminal size={15} />}
				/>
				<Metric
					label="Recorded AI tokens"
					value={hasRecordedUsage ? formatTokens(totalTokens) : '—'}
					detail={
						hasRecordedUsage
							? `${formatCount(totalSessions)} sessions · ${formatCount(totalTurns)} turns`
							: 'No session logs recorded'
					}
				/>
			</div>
			<AiModelShareBreakdown models={models} />
			<Card
				title="Human contributors"
				description="Optional custom profiles in contributors/people.toml are verified against Git commit authorship before display."
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Contributor</TableHead>
							<TableHead scope="col">Role</TableHead>
							<TableHead scope="col" className="text-right">
								Commits
							</TableHead>
							<TableHead scope="col" className="text-right">
								Share
							</TableHead>
							<TableHead scope="col">Active</TableHead>
							<TableHead scope="col" className="text-right">
								Lines
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{humans.map((person) => (
							<TableRow key={person.id}>
								<TableCell>
									<div className="flex items-center gap-3">
										<Avatar className="size-8">
											<AvatarFallback>
												{contributorInitials(person.display_name)}
											</AvatarFallback>
										</Avatar>
										<div className="flex flex-col gap-0.5">
											<div className="flex items-center gap-2">
												{person.url ? (
													<a
														href={person.url}
														target="_blank"
														rel="noreferrer noopener"
														className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"
													>
														<span>{person.display_name}</span>
														<ExternalLink size={13} />
													</a>
												) : (
													<span className="font-medium text-foreground">
														{person.display_name}
													</span>
												)}
												{person.verified && (
													<Badge className="bg-success/15 text-success">
														<ShieldCheck size={12} />
														<span>Verified</span>
													</Badge>
												)}
											</div>
											{person.github && (
												<span className="font-mono text-xs text-muted-foreground">
													@{person.github}
												</span>
											)}
										</div>
									</div>
								</TableCell>
								<TableCell className="text-muted-foreground">
									{person.role ?? 'Contributor'}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatCount(person.commit_count)}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatShare(person.percentage_share)}
								</TableCell>
								<TableCell className="font-mono text-xs text-muted-foreground">
									{formatDateRange(
										person.first_commit_date,
										person.last_commit_date,
									)}
								</TableCell>
								<TableCell className="text-right font-mono text-xs">
									<span className="text-success">
										{formatSignedLines(person.lines_added, '+')}
									</span>{' '}
									<span className="text-destructive">
										{formatSignedLines(person.lines_deleted, '-')}
									</span>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>
			<Card
				title="AI models"
				description="Normalized model families preserving exact versions, commit share, and optional recorded session usage."
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Model</TableHead>
							<TableHead scope="col">Family</TableHead>
							<TableHead scope="col">Agent</TableHead>
							<TableHead scope="col" className="text-right">
								Commits
							</TableHead>
							<TableHead scope="col" className="text-right">
								Repo share
							</TableHead>
							<TableHead scope="col" className="text-right">
								Sessions
							</TableHead>
							<TableHead scope="col" className="text-right">
								Turns
							</TableHead>
							<TableHead scope="col" className="text-right">
								Tokens
							</TableHead>
							<TableHead scope="col">Active</TableHead>
							<TableHead scope="col" className="text-right">
								Lines
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{models.map((model) => (
							<TableRow key={model.id}>
								<TableCell>
									<div className="flex flex-col">
										<span className="font-medium text-foreground">
											{model.name}
										</span>
										<span className="font-mono text-xs text-muted-foreground">
											{model.id}
										</span>
									</div>
								</TableCell>
								<TableCell>
									<Badge className="bg-muted text-foreground">
										{model.family}
									</Badge>
								</TableCell>
								<TableCell className="text-muted-foreground">
									{model.agent}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatCount(model.commit_count)}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatShare(model.percentage_share)}
								</TableCell>
								<TableCell className="text-right font-mono">
									{model.sessions === null ? '—' : formatCount(model.sessions)}
								</TableCell>
								<TableCell className="text-right font-mono">
									{model.turns === null ? '—' : formatCount(model.turns)}
								</TableCell>
								<TableCell
									className="text-right font-mono"
									title={
										model.tokens === null
											? undefined
											: `${formatCount(model.tokens)} tokens`
									}
								>
									{formatTokens(model.tokens)}
								</TableCell>
								<TableCell className="font-mono text-xs text-muted-foreground">
									{formatDateRange(
										model.first_commit_date,
										model.last_commit_date,
									)}
								</TableCell>
								<TableCell className="text-right font-mono text-xs">
									<span className="text-success">
										{formatSignedLines(model.lines_added, '+')}
									</span>{' '}
									<span className="text-destructive">
										{formatSignedLines(model.lines_deleted, '-')}
									</span>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
				<p className="mt-4 text-xs leading-relaxed text-muted-foreground">
					Synchronized with build statistics via{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						sh syscraft stats --write
					</code>{' '}
					(also available at{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						/api/credits
					</code>
					).
				</p>
			</Card>
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
				<Metric
					label="Lines of code"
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
