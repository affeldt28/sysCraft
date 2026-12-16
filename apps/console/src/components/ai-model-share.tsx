import { Card } from '@/components/shared/ui';
import { Badge } from '@/components/ui/badge';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { formatCount, formatSignedLines, formatTokens } from '@/lib/build-stats';
import { formatDateRange, formatShare, type ModelCredit } from '@/lib/credits';

const MODEL_SEGMENT_CLASSES = [
	'bg-chart-1',
	'bg-chart-2',
	'bg-chart-3',
	'bg-chart-4',
	'bg-chart-5',
] as const;

export function AiModelShareBreakdown({ models }: { models: ModelCredit[] }) {
	return (
		<Card
			title="AI model share breakdown"
			description="Distribution of AI-attributed commits across detected model versions, with per-model attribution and session usage."
		>
			{models.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No AI model attribution traces have been recorded in Git history yet.
				</p>
			) : (
				<div className="flex flex-col gap-5">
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
										{model.tokens !== null
											? ` · ${formatTokens(model.tokens)}`
											: ''}
									</div>
								</div>
							</div>
						))}
					</div>
					<div className="border-t pt-4">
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
										Share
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
								{models.map((model, index) => (
									<TableRow key={model.id}>
										<TableCell>
											<div className="flex items-center gap-2.5">
												<span
													aria-hidden="true"
													className={`size-2.5 shrink-0 rounded-full ${MODEL_SEGMENT_CLASSES[index % MODEL_SEGMENT_CLASSES.length]}`}
												/>
												<div className="flex flex-col">
													<span className="font-medium text-foreground">
														{model.name}
													</span>
													<span className="font-mono text-xs text-muted-foreground">
														{model.id}
													</span>
												</div>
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
											{formatShare(model.ai_share_percentage)}
										</TableCell>
										<TableCell className="text-right font-mono">
											{model.sessions === null
												? '—'
												: formatCount(model.sessions)}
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
					</div>
				</div>
			)}
		</Card>
	);
}
