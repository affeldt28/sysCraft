import {
	builtInPhpVersions,
	defaultPhpVersion,
	type PhpVersion,
	phpVersionSchema,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
	Card,
	DataTable,
	NavLink,
	PageHeader,
	translateStatus,
	useFeedback,
} from '@/components/shared/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Plus, SlidersHorizontal, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { formatDateTime } from '@/lib/format';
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
import { m } from '@/paraglide/messages';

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
		<Card title={m.php_default_title()} description={m.php_default_desc()}>
			<div className="flex flex-wrap items-end gap-3">
				<label className="block min-w-48 space-y-2 text-sm">
					<span className="flex items-center gap-2">
						{m.php_version_label()}
						{project && version && <PhpOverrideMark label={m.php_overrides_global()} />}
					</span>
					<SearchableSelect
						aria-label={m.php_version_label()}
						value={version}
						onChange={(event) => setDraft(event.target.value as PhpVersion | '')}
						disabled={save.isPending || (!project && !preferences.data)}
					>
						{project && <option value="">{m.php_use_global_default()}</option>}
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
					{save.isPending ? m.common_saving() : m.php_save_default()}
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
			title: m.php_unregister_title({ branch }),
			message: m.php_unregister_message(),
			label: m.php_unregister_button(),
			action: async () => {
				const result = unwrap(await removePhpVersion({ data: branch }));
				if (result.status === 'global_default') throw new Error(m.php_err_global_default());
				if (result.status === 'project_default')
					throw new Error(m.php_err_project_default());
				if (result.status === 'website_in_use') throw new Error(m.php_err_website_in_use());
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
		</span>
	);

	const register = useMutation({
		mutationFn: async ({ branch }: { branch: string; fromRelease?: boolean }) => {
			const result = unwrap(await addPhpVersion({ data: branch }));
			if (result.status === 'missing_images') throw new Error(m.php_err_missing_images());
			if (result.status === 'registry_unavailable')
				throw new Error(m.php_err_registry_unavailable());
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
			title: websiteIds ? m.php_update_selected_title() : m.php_update_all_title(),
			message: m.php_update_confirm_message({ version }),
			label: m.php_update_confirm_button(),
			action: async () => {
				await update.mutateAsync(websiteIds);
			},
		});
	}
	return (
		<>
			<PageHeader title={m.nav_php()} description={m.php_page_desc()} />
			<div className="space-y-5">
				<PhpDefault />
				<Card title={m.php_add_title()} description={m.php_add_desc()}>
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
							<span className="mb-3 block">{m.php_new_version()}</span>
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
								? m.php_checking_images()
								: m.php_add_button()}
						</Button>
					</form>
					{manualRegistration && register.isSuccess && (
						<p role="status" className="mt-3 text-sm">
							{m.php_added_status()}
						</p>
					)}
					{manualRegistration && register.error && (
						<FieldError className="mt-3">{register.error.message}</FieldError>
					)}
				</Card>
				<Card title={m.php_releases_title()}>
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<a
							href="https://www.php.net/releases/?view=supported"
							target="_blank"
							rel="noreferrer"
							className="text-sm text-accent-text underline underline-offset-4"
						>
							{m.php_releases_link()}
						</a>
						<p className="text-sm text-muted-foreground" role="status">
							{releaseStatus.isError
								? m.php_releases_error()
								: releaseStatus.data?.checkedAt
									? m.php_releases_checked({
											time: formatDateTime(releaseStatus.data.checkedAt),
										})
									: m.php_releases_waiting()}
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
											aria-label={m.php_latest_release_aria()}
										>
											{release.latest}
										</code>
										{deprecation(release.branch) && (
											<Badge className="bg-warning-surface text-warning">
												{m.php_badge_deprecated()}
											</Badge>
										)}
										{registered.includes(release.branch) && (
											<Badge
												className="bg-green-900 text-green-100"
												aria-label={m.php_badge_registered_aria()}
											>
												{m.php_badge_registered()}
											</Badge>
										)}
										{newest === release.branch && (
											<Badge className="bg-accent text-accent-foreground">
												{m.php_badge_newest()}
											</Badge>
										)}
										{release.state === 'security' && (
											<Badge className="bg-muted text-muted-foreground">
												{m.php_badge_security()}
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
											aria-label={m.php_unregister_aria({
												branch: release.branch,
											})}
											onClick={() => requestUnregister(release.branch)}
										>
											<X size={14} aria-hidden="true" />
											{m.php_unregister_short()}
										</Button>
									) : (
										<Button
											type="button"
											variant="outline"
											disabled={
												!preferences.data || busy || register.isPending
											}
											aria-label={m.php_register_aria({
												branch: release.branch,
											})}
											onClick={() =>
												void run(
													() =>
														register.mutateAsync({
															branch: release.branch,
															fromRelease: true,
														}),
													m.php_registered_toast({
														branch: release.branch,
													}),
												)
											}
										>
											<Plus size={14} aria-hidden="true" />
											{m.php_register_short()}
										</Button>
									)}
								</li>
							))}
					</ul>
				</Card>
				<Card title={m.nav_wordpress()}>
					<div className="mb-4 flex flex-wrap items-end gap-3">
						<label className="block min-w-48 space-y-2 text-sm">
							<span>{m.php_target_version()}</span>
							<SearchableSelect
								aria-label={m.php_target_version()}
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
							{m.php_update_all_sites()}
						</Button>
					</div>
					{sites.isPending && <p role="status">{m.php_loading_websites()}</p>}
					{(sites.error || update.error) && (
						<FieldError>{(sites.error ?? update.error)?.message}</FieldError>
					)}
					<DataTable
						rows={wordpress}
						searchLabel={m.php_search_wordpress()}
						empty={m.php_empty_wordpress()}
						bulk={(ids) => (
							<Button
								type="button"
								variant="outline"
								disabled={update.isPending}
								onClick={() => requestUpdate(ids)}
							>
								{m.php_update_selected()}
							</Button>
						)}
						columns={[
							{
								key: 'name',
								label: m.maintenance_col_website(),
								value: (site) => site.name,
								render: (site) => (
									<NavLink href={`/websites/${site.id}`}>{site.name}</NavLink>
								),
							},
							{
								key: 'php',
								label: m.php_col_observed(),
								value: (site) =>
									site.observation?.runtime.php.version ?? m.common_unavailable(),
								render: (site) =>
									site.observation
										? branchLabel(site.observation.runtime.php.version)
										: m.common_unavailable(),
							},
							{
								key: 'desired',
								label: m.php_col_configured(),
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
																? m.php_overrides_project()
																: m.php_overrides_global()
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
								value: (site) => translateStatus(site.provisioningStatus),
							},
						]}
					/>
					{update.data && (
						<div className="mt-4 space-y-2 text-sm" role="status">
							<p>
								{m.php_update_result_summary({
									queued: update.data.filter(
										(result) => result.status === 'queued',
									).length,
									unchanged: update.data.filter(
										(result) => result.status === 'unchanged',
									).length,
									skipped: update.data.filter(
										(result) => result.status === 'skipped',
									).length,
								})}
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
