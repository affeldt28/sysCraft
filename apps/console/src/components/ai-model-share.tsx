import type { ReactNode } from 'react';
import { Card } from '@/components/shared/ui';
import { formatCount, formatTokens } from '@/lib/build-stats';
import { formatShare, type ModelCredit } from '@/lib/credits';

const MODEL_SEGMENT_CLASSES = [
	'bg-chart-1',
	'bg-chart-2',
	'bg-chart-3',
	'bg-chart-4',
	'bg-chart-5',
] as const;

export function AiModelShareBreakdown({
	models,
	footer,
}: {
	models: ModelCredit[];
	footer?: ReactNode;
}) {
	return (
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
										{model.tokens !== null
											? ` · ${formatTokens(model.tokens)}`
											: ''}
									</div>
								</div>
							</div>
						))}
					</div>
					{footer}
				</div>
			)}
		</Card>
	);
}
