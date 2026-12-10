import { BrandLogo } from '@/components/brand-logo';
import { Card, Metric, PageHeader, Tabs } from '@/components/shared/ui';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ExternalLink, Globe, Terminal, User } from '@/components/ui/icons';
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
	contributorInitials,
	formatCount,
	formatSignedLines,
	formatTokens,
} from '@/lib/build-stats';

export const settingsTabs = [
	{ label: 'General', href: '/settings' },
	{ label: 'About', href: '/settings/about' },
];

export function AboutPage({ stats = buildStats }: { stats?: BuildStats }) {
	const totalTextLines = Math.max(1, stats.allTrackedText.totalLines);
	const aiModelCount = stats.models.filter((model) => model.id !== 'direct').length;
	return (
		<>
			<PageHeader
				title="About SysCraft"
				description="Codebase metrics, contributors and AI models used to build SysCraft."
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
					<a
						href={stats.repositoryUrl}
						target="_blank"
						rel="noreferrer noopener"
						className="inline-flex shrink-0 items-center gap-2 self-start rounded-md border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted sm:self-center"
					>
						<Globe size={15} />
						<span>Source repository</span>
						<ExternalLink size={14} className="text-muted-foreground" />
					</a>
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
					value={formatCount(stats.totalCommits)}
					detail={`${formatSignedLines(stats.totalLinesAdded, '+')} / ${formatSignedLines(stats.totalLinesRemoved, '-')} lines (excl. lockfiles)`}
				/>
				<Metric
					label="Contributors"
					value={formatCount(stats.contributors.length)}
					detail="Real git commit authors"
					icon={<User size={15} />}
				/>
				<Metric
					label="Recorded AI tokens"
					value={formatTokens(stats.totalTokens)}
					detail={`${formatCount(aiModelCount)} models · ${formatCount(stats.totalSessions)} sessions · ${formatCount(stats.totalTurns)} turns`}
				/>
			</div>
			<Card
				title="Contributors"
				description="Real contributors recorded in git commit history (line counts exclude lockfiles and generated files)."
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Contributor</TableHead>
							<TableHead scope="col" className="text-right">
								Commits
							</TableHead>
							<TableHead scope="col" className="text-right">
								Lines added
							</TableHead>
							<TableHead scope="col" className="text-right">
								Lines removed
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{stats.contributors.map((contributor) => (
							<TableRow key={contributor.name}>
								<TableCell>
									<div className="flex items-center gap-3">
										<Avatar className="size-8">
											<AvatarFallback>
												{contributorInitials(contributor.name)}
											</AvatarFallback>
										</Avatar>
										{contributor.profileUrl ? (
											<a
												href={contributor.profileUrl}
												target="_blank"
												rel="noreferrer noopener"
												className="inline-flex items-center gap-1.5"
											>
												<span>{contributor.name}</span>
												<ExternalLink size={13} />
											</a>
										) : (
											<span className="font-medium">{contributor.name}</span>
										)}
									</div>
								</TableCell>
								<TableCell className="text-right">
									{formatCount(contributor.commits)}
								</TableCell>
								<TableCell className="text-right font-mono text-success">
									{formatSignedLines(contributor.linesAdded, '+')}
								</TableCell>
								<TableCell className="text-right font-mono text-destructive">
									{formatSignedLines(contributor.linesRemoved, '-')}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>
			<Card
				title="AI models used"
				description="Commit and line attribution derived from git trailers, paired with optional recorded session and token usage."
			>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead scope="col">Model</TableHead>
							<TableHead scope="col">Agent</TableHead>
							<TableHead scope="col" className="text-right">
								Commits
							</TableHead>
							<TableHead scope="col" className="text-right">
								Lines added
							</TableHead>
							<TableHead scope="col" className="text-right">
								Lines removed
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
						</TableRow>
					</TableHeader>
					<TableBody>
						{stats.models.map((model) => (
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
								<TableCell className="text-muted-foreground">
									{model.agent}
								</TableCell>
								<TableCell className="text-right">
									{formatCount(model.commits)}
								</TableCell>
								<TableCell className="text-right font-mono text-success">
									{formatSignedLines(model.linesAdded, '+')}
								</TableCell>
								<TableCell className="text-right font-mono text-destructive">
									{formatSignedLines(model.linesRemoved, '-')}
								</TableCell>
								<TableCell className="text-right">
									{model.sessions === null ? '—' : formatCount(model.sessions)}
								</TableCell>
								<TableCell className="text-right">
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
							</TableRow>
						))}
					</TableBody>
				</Table>
				<p className="mt-4 text-xs leading-relaxed text-muted-foreground">
					A session is one chat thread opened with a coding agent in this repository; a
					turn is one prompt-and-response cycle (or automated review pass). Refresh
					metrics with{' '}
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
						sh syscraft stats --write
					</code>
					.
				</p>
			</Card>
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
