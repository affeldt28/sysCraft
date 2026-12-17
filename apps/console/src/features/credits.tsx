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
import { visibleSettingsTabs } from '@/features/about';
import {
	type BuildStats,
	buildStats,
	components,
	contributorInitials,
	formatCount,
	formatSignedLines,
	formatTokens,
} from '@/lib/build-stats';
import { type CreditsData, creditsData, formatShare } from '@/lib/credits';
import { useRuntime } from '@/lib/live-context';
import { m } from '@/paraglide/messages';

export function CreditsPage({
	credits = creditsData,
	stats = buildStats,
}: {
	credits?: CreditsData;
	stats?: BuildStats;
}) {
	const { user } = useRuntime();
	const { summary, humans, models } = credits;
	const totalTextLines = Math.max(1, stats.allTrackedText.totalLines);
	const humanOnlyCommits = Math.max(0, summary.total_commits - summary.ai_assisted_commits);
	const humanOnlyPercent =
		summary.total_commits > 0 ? (humanOnlyCommits / summary.total_commits) * 100 : 0;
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
			<PageHeader title={m.nav_credits_ai_models()} description={m.credits_description()} />
			<Tabs
				items={visibleSettingsTabs(user)}
				active="/settings/credits"
				label={m.settings_tabs_aria()}
			/>
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
				<Metric
					label={m.credits_metric_total_commits()}
					value={formatCount(summary.total_commits)}
					detail={
						summary.lines_included
							? m.credits_lines_detail({
									added: formatSignedLines(summary.lines_added, '+'),
									deleted: formatSignedLines(summary.lines_deleted, '-'),
								})
							: m.credits_commits_split_detail({
									ai: formatCount(summary.ai_assisted_commits),
									human: formatCount(humanOnlyCommits),
								})
					}
					icon={<Activity size={15} />}
				/>
				<Metric
					label={m.credits_metric_humans()}
					value={formatCount(humans.length)}
					detail={
						humanOnlyCommits === 1
							? m.credits_human_commits_one({
									count: formatCount(humanOnlyCommits),
									share: formatShare(humanOnlyPercent),
								})
							: m.credits_human_commits_other({
									count: formatCount(humanOnlyCommits),
									share: formatShare(humanOnlyPercent),
								})
					}
					icon={<User size={15} />}
				/>
				<Metric
					label={m.credits_metric_ai_models()}
					value={formatCount(models.length)}
					detail={
						summary.ai_assisted_commits === 1
							? m.credits_ai_commits_one({
									count: formatCount(summary.ai_assisted_commits),
									share: formatShare(aiAssistedPercent),
								})
							: m.credits_ai_commits_other({
									count: formatCount(summary.ai_assisted_commits),
									share: formatShare(aiAssistedPercent),
								})
					}
					icon={<Terminal size={15} />}
				/>
				<Metric
					label={m.credits_metric_tokens()}
					value={hasRecordedUsage ? formatTokens(totalTokens) : '—'}
					detail={
						hasRecordedUsage
							? m.credits_tokens_detail({
									sessions: formatCount(totalSessions),
									turns: formatCount(totalTurns),
								})
							: m.credits_no_sessions()
					}
				/>
			</div>
			<AiModelShareBreakdown models={models} />
			<Card title={m.credits_metric_humans()} description={m.credits_humans_desc()}>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">{m.credits_col_contributor()}</TableHead>
							<TableHead scope="col">{m.credits_col_role()}</TableHead>
							<TableHead scope="col" className="text-right">
								{m.ai_col_commits()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.ai_col_share()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.ai_col_lines()}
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
														<span>{m.status_verified()}</span>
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
									{person.role ?? m.credits_role_default()}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatCount(person.commit_count)}
								</TableCell>
								<TableCell className="text-right font-mono">
									{formatShare(person.percentage_share)}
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
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
				<Metric
					label={m.credits_metric_loc()}
					value={formatCount(stats.sourceCode.totalLines)}
					detail={m.credits_loc_detail({
						production: formatCount(stats.productionCode.totalLines),
						test: formatCount(stats.testCode.totalLines),
						files: formatCount(stats.sourceCode.files),
					})}
					icon={<Terminal size={15} />}
				/>
				<Metric
					label={m.credits_metric_tracked_files()}
					value={formatCount(stats.allTrackedText.files)}
					detail={m.credits_tracked_files_detail({
						lines: formatCount(stats.allTrackedText.totalLines),
						categories: formatCount(stats.languages.length),
					})}
				/>
			</div>
			<Card
				title={m.credits_by_component_title()}
				description={m.credits_by_component_desc()}
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">{m.credits_col_component()}</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_files()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_total_lines()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_non_blank()}
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{components.map(({ id, name }) => {
							const counts = stats.components[id];
							return (
								<TableRow key={id}>
									<TableCell className="font-medium">{name}</TableCell>
									<TableCell className="text-right">
										{formatCount(counts.files)}
									</TableCell>
									<TableCell className="text-right font-mono">
										{formatCount(counts.totalLines)}
									</TableCell>
									<TableCell className="text-right font-mono text-muted-foreground">
										{formatCount(counts.nonBlankLines)}
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</Card>
			<Card title={m.credits_by_language_title()} description={m.credits_by_language_desc()}>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">{m.credits_col_category()}</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_files()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_total_lines()}
							</TableHead>
							<TableHead scope="col" className="text-right">
								{m.credits_col_non_blank()}
							</TableHead>
							<TableHead scope="col">{m.ai_col_share()}</TableHead>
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
										<div className="flex min-w-30 items-center gap-3">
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
							<TableCell>{m.credits_total_source()}</TableCell>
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
							<TableCell>{m.credits_total_tracked()}</TableCell>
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
