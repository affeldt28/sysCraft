import {
	builtInPhpVersions,
	defaultPhpVersion,
	type PhpVersion,
	phpVersionSchema,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, DataTable, NavLink, PageHeader, useFeedback } from '@/components/shared/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Plus, SlidersHorizontal, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	addPhpVersion,
	getPhpReleaseStatus,
	getPreferences,
	removePhpVersion,
	updatePreferences,
} from '@/lib/infrastructure.functions';
import { getProjects, updateProject } from '@/lib/projects.functions';
import { unwrap } from '@/lib/providers';
import { getWebsites, updateWebsitePhpVersions } from '@/lib/websites.functions';

export function PhpOverrideMark({ label }: { label: string }) {
	return (
		<span
			className="inline-flex text-muted-foreground"
			role="img"
			aria-label={label}
			title={label}
		>
			<SlidersHorizontal size={14} aria-hidden="true" />
		</span>
	);
}

export function PhpDefault({
	project,
}: {
	project?: { id: string; defaultPhpVersion?: PhpVersion | null };
}) {
	const cache = useQueryClient();
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const current = project
		? (project.defaultPhpVersion ?? '')
		: (preferences.data?.defaultPhpVersion ?? defaultPhpVersion);
	const [draft, setDraft] = useState<PhpVersion | ''>();
	const version = draft ?? current;
	const save = useMutation({
		mutationFn: async () => {
			if (project) {
				unwrap(
					await updateProject({
						data: { id: project.id, defaultPhpVersion: version || null },
					}),
				);
			} else {
				unwrap(
					await updatePreferences({
						data: { defaultPhpVersion: phpVersionSchema.parse(version) },
					}),
				);
			}
		},
		onSuccess: async () => {
			await (project
				? Promise.all([
						cache.invalidateQueries({ queryKey: ['projects'] }),
						cache.invalidateQueries({ queryKey: ['project', project.id] }),
					])
				: cache.invalidateQueries({ queryKey: ['preferences'] }));
			setDraft(undefined);
		},
	});
	return (
		<Card
			title="Default PHP version"
			description="Used for new WordPress websites. Each website can override this version."
		>
			<div className="flex flex-wrap items-end gap-3">
				<label className="block min-w-48 space-y-2 text-sm">
					<span className="flex items-center gap-2">
						PHP version
						{project && version && (
							<PhpOverrideMark label="Overrides the global PHP default" />
						)}
					</span>
					<SearchableSelect
						aria-label="PHP version"
						value={version}
						onChange={(event) => setDraft(event.target.value as PhpVersion | '')}
						disabled={save.isPending || (!project && !preferences.data)}
					>
						{project && <option value="">Use global default</option>}
						{(preferences.data?.phpVersions ?? builtInPhpVersions).map((item) => (
							<option key={item} value={item}>
								PHP {item}
							</option>
						))}
					</SearchableSelect>
				</label>
				<Button
					type="button"
					disabled={version === current || save.isPending}
					onClick={() => save.mutate()}
				>
					{save.isPending ? 'Saving…' : 'Save default'}
				</Button>
			</div>
			{(save.error || preferences.error) && (
				<FieldError className="mt-3">
					{(save.error ?? preferences.error)?.message}
				</FieldError>
			)}
		</Card>
	);
}

export function PhpManagement() {
	const cache = useQueryClient();
	const { busy, confirm, run } = useFeedback();
	const [targetVersion, setVersion] = useState<PhpVersion>();
	const [newVersion, setNewVersion] = useState('');
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const releaseStatus = useQuery({
		queryKey: ['php-releases'],
		queryFn: async () => unwrap(await getPhpReleaseStatus()),
		refetchInterval: 60_000,
	});
	const registered: readonly string[] = preferences.data?.phpVersions ?? builtInPhpVersions;
	const version =
		targetVersion && registered.includes(targetVersion)
			? targetVersion
			: (preferences.data?.defaultPhpVersion ?? defaultPhpVersion);
	function requestUnregister(branch: string) {
		confirm({
			title: `Unregister PHP ${branch}?`,
			message: 'This removes the branch from PHP version selectors.',
			label: 'Unregister PHP version',
			action: async () => {
				const result = unwrap(await removePhpVersion({ data: branch }));
				if (result.status === 'global_default')
					throw new Error('Choose a different global PHP default first.');
				if (result.status === 'project_default')
					throw new Error(
						'Change the PHP defaults in projects that use this branch first.',
					);
				if (result.status === 'website_in_use')
					throw new Error(
						'Update the WordPress websites that still use this branch first.',
					);
				await cache.invalidateQueries({ queryKey: ['preferences'] });
			},
		});
	}

	const releases = (releaseStatus.data?.releases ?? []).slice().reverse();
	const newest = releases.find((release) => release.state !== 'eol')?.branch;
	const deprecation = (branch: string) =>
		releases.find((release) => release.branch === branch)?.state === 'eol';
	const branchLabel = (branch: string) => (
		<span className="inline-flex flex-wrap items-center gap-2">
			<code>{branch}</code>
			{deprecation(branch) && (
				<Badge className="bg-warning-surface text-warning">Deprecated</Badge>
			)}
		</span>
	);

	const register = useMutation({
		mutationFn: async ({ branch }: { branch: string; fromRelease?: boolean }) => {
			const result = unwrap(await addPhpVersion({ data: branch }));
			if (result.status === 'missing_images')
				throw new Error(
					'The matching WordPress images are unavailable for this PHP branch.',
				);
			if (result.status === 'registry_unavailable')
				throw new Error('Docker Hub could not verify the images. Try again later.');
		},
		onSuccess: async (_result, { fromRelease }) => {
			await cache.invalidateQueries({ queryKey: ['preferences'] });
			if (!fromRelease) setNewVersion('');
		},
	});
	const manualRegistration = !register.variables?.fromRelease;
	const sites = useQuery({
		queryKey: ['websites'],
		queryFn: async () => unwrap(await getWebsites()),
	});
	const projects = useQuery({
		queryKey: ['projects'],
		queryFn: async () => unwrap(await getProjects()),
	});
	const wordpress = (sites.data ?? []).filter(
		(site) =>
			site.type === 'wordpress' && site.desiredState !== 'deleted' && site.lastDeploymentAt,
	);
	const update = useMutation({
		mutationFn: async (websiteIds?: string[]) =>
			unwrap(
				await updateWebsitePhpVersions({
					data: {
						idempotencyKey: crypto.randomUUID(),
						version,
						websiteIds,
						acknowledgeDowntime: true,
					},
				}),
			),
		onSuccess: () => cache.invalidateQueries({ queryKey: ['websites'] }),
	});
	function requestUpdate(websiteIds?: string[]) {
		confirm({
			title: websiteIds
				? 'Update PHP on selected websites?'
				: 'Update PHP on all WordPress websites?',
			message: `Changing to PHP ${version} recreates affected containers and may briefly interrupt service. Confirm you have any backups you need.`,
			label: 'Queue PHP update',
			action: async () => {
				await update.mutateAsync(websiteIds);
			},
		});
	}
	return (
		<>
			<PageHeader
				title="PHP runtimes"
				description="Manage the default for new sites and update existing WordPress containers."
			/>
			<div className="space-y-5">
				<PhpDefault />
				<Card
					title="Add a PHP version"
					description="Enter a major.minor branch. SysCraft checks for matching official WordPress runtime and command-line images."
				>
					<form
						className="flex flex-wrap items-end gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							const parsed = phpVersionSchema.safeParse(newVersion.trim());
							if (parsed.success && !register.isPending && !busy)
								register.mutate({ branch: parsed.data });
						}}
					>
						<label className="block min-w-48 space-y-2 text-sm">
							<span className="mb-3 block">New PHP version</span>
							<Input
								required
								value={newVersion}
								placeholder="9.0"
								maxLength={5}
								disabled={register.isPending || busy}
								onChange={(event) => {
									setNewVersion(event.target.value);
									register.reset();
								}}
							/>
						</label>
						<Button
							type="submit"
							disabled={
								register.isPending ||
								busy ||
								!phpVersionSchema.safeParse(newVersion.trim()).success
							}
						>
							{manualRegistration && register.isPending
								? 'Checking images…'
								: 'Add PHP version'}
						</Button>
					</form>
					{manualRegistration && register.isSuccess && (
						<p role="status" className="mt-3 text-sm">
							PHP version is available to select.
						</p>
					)}
					{manualRegistration && register.error && (
						<FieldError className="mt-3">{register.error.message}</FieldError>
					)}
				</Card>
				<Card title="Registered PHP versions">
					<ul className="divide-y divide-border">
						{preferences.data?.phpVersions.map((branch) => (
							<li
								className="flex items-center justify-between gap-2 py-2"
								key={branch}
							>
								{branchLabel(branch)}
								<Button
									type="button"
									variant="outline"
									aria-label={`Unregister PHP ${branch}`}
									onClick={() => requestUnregister(branch)}
								>
									Unregister
								</Button>
							</li>
						))}
					</ul>
				</Card>
				<Card title="PHP releases">
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<a
							href="https://www.php.net/releases/?view=supported"
							target="_blank"
							rel="noreferrer"
							className="text-sm text-accent-text underline underline-offset-4"
						>
							Current PHP releases on PHP.net
						</a>
						<p className="text-sm text-muted-foreground" role="status">
							{releaseStatus.isError
								? 'Release status could not be loaded.'
								: releaseStatus.data?.checkedAt
									? `Last checked ${new Date(releaseStatus.data.checkedAt).toLocaleString()}`
									: 'Waiting for the automatic release check.'}
						</p>
					</div>
					<ul className="divide-y divide-border">
						{releases
							.filter(
								(release) =>
									release.state !== 'eol' || registered.includes(release.branch),
							)
							.map((release) => (
								<li
									className="flex flex-wrap items-center justify-between gap-2 py-2"
									key={release.branch}
								>
									<div className="flex flex-wrap items-center gap-2 text-sm">
										{branchLabel(release.branch)}
										<code
											className="text-muted-foreground"
											aria-label="Latest release"
										>
											{release.latest}
										</code>
										{registered.includes(release.branch) && (
											<Badge className="bg-muted text-muted-foreground">
												Registered
											</Badge>
										)}
										{newest === release.branch && (
											<Badge className="bg-accent text-accent-foreground">
												Newest branch
											</Badge>
										)}
										{release.state === 'security' && (
											<Badge className="bg-muted text-muted-foreground">
												Security fixes only
											</Badge>
										)}
									</div>
									{registered.includes(release.branch) ? (
										<Button
											type="button"
											variant="outline"
											disabled={
												!preferences.data || busy || register.isPending
											}
											aria-label={`Unregister PHP ${release.branch}`}
											onClick={() => requestUnregister(release.branch)}
										>
											<X size={14} aria-hidden="true" />
											Unregister
										</Button>
									) : (
										<Button
											type="button"
											variant="outline"
											disabled={
												!preferences.data || busy || register.isPending
											}
											aria-label={`Register PHP ${release.branch}`}
											onClick={() =>
												void run(
													() =>
														register.mutateAsync({
															branch: release.branch,
															fromRelease: true,
														}),
													`PHP ${release.branch} registered.`,
												)
											}
										>
											<Plus size={14} aria-hidden="true" />
											Register
										</Button>
									)}
								</li>
							))}
					</ul>
				</Card>
				<Card title="WordPress websites">
					<div className="mb-4 flex flex-wrap items-end gap-3">
						<label className="block min-w-48 space-y-2 text-sm">
							<span>Target PHP version</span>
							<SearchableSelect
								aria-label="Target PHP version"
								value={version}
								onChange={(event) =>
									setVersion(phpVersionSchema.parse(event.target.value))
								}
								disabled={update.isPending}
							>
								{(preferences.data?.phpVersions ?? builtInPhpVersions).map(
									(item) => (
										<option key={item} value={item}>
											PHP {item}
										</option>
									),
								)}
							</SearchableSelect>
						</label>
						<Button
							type="button"
							variant="outline"
							disabled={!wordpress.length || update.isPending}
							onClick={() => requestUpdate()}
						>
							Update all WordPress websites
						</Button>
					</div>
					{sites.isPending && <p role="status">Loading websites…</p>}
					{(sites.error || update.error) && (
						<FieldError>{(sites.error ?? update.error)?.message}</FieldError>
					)}
					<DataTable
						rows={wordpress}
						searchLabel="Search WordPress websites"
						empty="No deployed WordPress websites."
						bulk={(ids) => (
							<Button
								type="button"
								variant="outline"
								disabled={update.isPending}
								onClick={() => requestUpdate(ids)}
							>
								Update selected
							</Button>
						)}
						columns={[
							{
								key: 'name',
								label: 'Website',
								value: (site) => site.name,
								render: (site) => (
									<NavLink href={`/websites/${site.id}`}>{site.name}</NavLink>
								),
							},
							{
								key: 'php',
								label: 'Observed PHP',
								value: (site) =>
									site.observation?.runtime.php.version ?? 'Unavailable',
								render: (site) =>
									site.observation
										? branchLabel(site.observation.runtime.php.version)
										: 'Unavailable',
							},
							{
								key: 'desired',
								label: 'Configured PHP',
								value: (site) => site.runtime.php.version,
								render: (site) => {
									const project = projects.data?.find(
										({ id }) => id === site.projectId,
									);
									const inherited =
										project?.defaultPhpVersion ??
										preferences.data?.defaultPhpVersion;
									return (
										<span className="inline-flex items-center gap-2">
											{branchLabel(site.runtime.php.version)}
											{inherited &&
												(!site.projectId || projects.data) &&
												site.runtime.php.version !== inherited && (
													<PhpOverrideMark
														label={
															project?.defaultPhpVersion
																? 'Overrides the project PHP default'
																: 'Overrides the global PHP default'
														}
													/>
												)}
										</span>
									);
								},
							},
							{
								key: 'status',
								label: 'Status',
								value: (site) => site.provisioningStatus,
							},
						]}
					/>
					{update.data && (
						<div className="mt-4 space-y-2 text-sm" role="status">
							<p>
								{update.data.filter((result) => result.status === 'queued').length}{' '}
								queued ·{' '}
								{
									update.data.filter((result) => result.status === 'unchanged')
										.length
								}{' '}
								already on target ·{' '}
								{update.data.filter((result) => result.status === 'skipped').length}{' '}
								skipped
							</p>
							{update.data
								.filter((result) => result.status === 'skipped')
								.map((result) => (
									<p key={result.id}>
										{result.name} · {result.detail}
									</p>
								))}
						</div>
					)}
				</Card>
			</div>
		</>
	);
}
