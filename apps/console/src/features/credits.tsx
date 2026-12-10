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
import { contributorInitials, formatCount, formatSignedLines } from '@/lib/build-stats';
import { type CreditsData, creditsData, formatDateRange, formatShare } from '@/lib/credits';

const MODEL_SEGMENT_CLASSES = [
	'bg-chart-1',
	'bg-chart-2',
	'bg-chart-3',
	'bg-chart-4',
	'bg-chart-5',
] as const;

export function CreditsPage({ credits = creditsData }: { credits?: CreditsData }) {
	const { summary, humans, models } = credits;
	const aiAssistedPercent =
		summary.total_commits > 0 ? (summary.ai_assisted_commits / summary.total_commits) * 100 : 0;

	return (
		<>
			<PageHeader
				title="Credits & AI Models"
				description="Human contributors and AI coding models attributed directly from repository Git history."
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
					label="Attributed diff volume"
					value={formatSignedLines(summary.lines_added, '+')}
					detail={`${formatSignedLines(summary.lines_deleted, '-')} deleted (excl. lockfiles)`}
				/>
			</div>
			<Card
				title="AI model share breakdown"
				description="Distribution of AI-attributed commits across detected model versions."
			>
				{models.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						No AI model attribution traces have been recorded in Git history yet.
					</p>
				) : (
					<div className="flex flex-col gap-4">
						<div
							role="img"
							aria-label={`AI model commit distribution across ${models.length} models`}
							className="flex h-3 w-full overflow-hidden rounded-sm bg-muted"
						>
							{models.map((model, index) => (
								<div
									key={model.id}
									className={
										MODEL_SEGMENT_CLASSES[index % MODEL_SEGMENT_CLASSES.length]
									}
									style={{
										width: `${Math.max(1, model.ai_share_percentage)}%`,
									}}
									title={`${model.name}: ${formatCount(model.commit_count)} commits (${formatShare(model.ai_share_percentage)} of AI-assisted commits)`}
								/>
							))}
						</div>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{models.map((model, index) => (
								<div
									key={model.id}
									className="flex items-center justify-between gap-3 rounded-md border bg-card px-3 py-2.5"
								>
									<div className="flex min-w-0 items-center gap-2.5">
										<span
											aria-hidden="true"
											className={`size-2.5 shrink-0 rounded-full ${MODEL_SEGMENT_CLASSES[index % MODEL_SEGMENT_CLASSES.length]}`}
										/>
										<div className="min-w-0">
											<div className="truncate text-sm font-medium text-foreground">
												{model.name}
											</div>
											<div className="truncate text-xs text-muted-foreground">
												{model.family} · {model.agent}
											</div>
										</div>
									</div>
									<div className="shrink-0 text-right font-mono text-xs">
										<div className="font-medium text-foreground">
											{formatShare(model.ai_share_percentage)}
										</div>
										<div className="text-muted-foreground">
											{formatCount(model.commit_count)} commits
										</div>
									</div>
								</div>
							))}
						</div>
					</div>
				)}
			</Card>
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
				description="Normalized model families preserving exact versions extracted from Git commit trailers and agent signatures."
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
					Generated automatically from Git history by{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						scripts/generate_credits.py
					</code>{' '}
					and bundled from{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						contributors/credits.json
					</code>{' '}
					(also available at{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						/api/credits
					</code>
					).
				</p>
			</Card>
		</>
	);
}
