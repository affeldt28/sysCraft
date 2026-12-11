import {
	builtInPhpVersions,
	defaultPhpVersion,
	type PhpVersion,
	phpVersionSchema,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, DataTable, NavLink, PageHeader, useFeedback } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { addPhpVersion, getPreferences, updatePreferences } from '@/lib/infrastructure.functions';
import { updateProject } from '@/lib/projects.functions';
import { unwrap } from '@/lib/providers';
import { getWebsites, updateWebsitePhpVersions } from '@/lib/websites.functions';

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
					<span>PHP version</span>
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
	const { confirm } = useFeedback();
	const [version, setVersion] = useState<PhpVersion>(defaultPhpVersion);
	const [newVersion, setNewVersion] = useState('');
	const preferences = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	const register = useMutation({
		mutationFn: async (branch: string) => unwrap(await addPhpVersion({ data: branch })),
		onSuccess: async (result) => {
			if (result.status === 'registered') {
				await cache.invalidateQueries({ queryKey: ['preferences'] });
				setNewVersion('');
			}
		},
	});
	const sites = useQuery({
		queryKey: ['websites'],
		queryFn: async () => unwrap(await getWebsites()),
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
							if (parsed.success && !register.isPending) register.mutate(parsed.data);
						}}
					>
						<label className="block min-w-48 space-y-2 text-sm">
							<span>New PHP version</span>
							<Input
								required
								value={newVersion}
								placeholder="9.0"
								maxLength={5}
								disabled={register.isPending}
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
								!phpVersionSchema.safeParse(newVersion.trim()).success
							}
						>
							{register.isPending ? 'Checking images…' : 'Add PHP version'}
						</Button>
					</form>
					{register.data?.status === 'registered' && (
						<p role="status" className="mt-3 text-sm">
							PHP version is available to select.
						</p>
					)}
					{register.data?.status === 'missing_images' && (
						<FieldError className="mt-3">
							The matching WordPress images are unavailable for this PHP branch.
						</FieldError>
					)}
					{register.data?.status === 'registry_unavailable' && (
						<FieldError className="mt-3">
							Docker Hub could not verify the images. Try again later.
						</FieldError>
					)}
					{register.error && (
						<FieldError className="mt-3">{register.error.message}</FieldError>
					)}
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
							},
							{
								key: 'desired',
								label: 'Configured PHP',
								value: (site) => site.runtime.php.version,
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
