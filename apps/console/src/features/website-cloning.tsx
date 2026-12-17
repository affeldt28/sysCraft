import type { WebsiteEnvironmentKind } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
	Card,
	ErrorState,
	FormField,
	INPUT_CLASS,
	LoadingState,
	NavLink,
	PageHeader,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { getCloneTargets, startWebsiteClone } from '@/lib/cloning.functions';
import { unwrap } from '@/lib/providers';
import { getWebsite } from '@/lib/websites.functions';

export function WebsiteClonePage({ websiteId }: { websiteId: string }) {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const siteQ = useQuery({
		queryKey: ['website', websiteId],
		queryFn: async () => unwrap(await getWebsite({ data: websiteId })),
	});
	const targetsQ = useQuery({
		queryKey: ['website-clone-targets', websiteId],
		queryFn: async () => unwrap(await getCloneTargets({ data: websiteId })),
	});
	const site = siteQ.data;
	const targets = targetsQ.data;

	const [targetServerId, setTargetServerId] = useState('');
	const [name, setName] = useState('');
	const [title, setTitle] = useState('');
	const [hostname, setHostname] = useState('');
	const [repositoryId, setRepositoryId] = useState('');
	const [environmentKind, setEnvironmentKind] = useState<WebsiteEnvironmentKind>('production');
	const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

	useEffect(() => {
		if (!site) return;
		if (!targetServerId) setTargetServerId(site.serverId);
		if (!name) setName(`${site.name}-clone`);
		if (!title) setTitle(`${site.title} (Clone)`);
		if (!hostname) setHostname(`clone.${site.primaryDomain}`);
	}, [site, targetServerId, name, title, hostname]);

	useEffect(() => {
		if (!targets || repositoryId) return;
		const first = targets.repositories[0];
		if (first) setRepositoryId(first.id);
	}, [targets, repositoryId]);

	const cloneMut = useMutation({
		mutationFn: async () =>
			unwrap(
				await startWebsiteClone({
					data: {
						idempotencyKey,
						sourceWebsiteId: websiteId,
						targetServerId,
						name: name.trim(),
						title: title.trim() || undefined,
						hostname: hostname.trim().toLowerCase(),
						...(crossServer && repositoryId ? { repositoryId } : {}),
						environmentKind,
					},
				}),
			),
		onSuccess: (res) => {
			setIdempotencyKey(crypto.randomUUID());
			qc.invalidateQueries({ queryKey: ['websites'] });
			navigate({ to: '/websites/$websiteId', params: { websiteId: res.website.id } });
		},
	});

	if (siteQ.error) return <ErrorState error={siteQ.error} />;
	if (!site || !targets) {
		return <LoadingState message="Loading website cloning targets…" />;
	}

	const crossServer = targetServerId !== '' && targetServerId !== site.serverId;
	const selectedServer = targets.servers.find((s) => s.id === targetServerId);
	const missingTargetDb = Boolean(selectedServer && !selectedServer.hasHostingDatabase);
	const missingS3Repo = crossServer && targets.repositories.length === 0;

	return (
		<>
			<PageHeader
				title={`Clone ${site.name}`}
				description={`Duplicate ${site.primaryDomain} with isolated storage, database, and credentials`}
				children={
					<Button asChild variant="outline">
						<NavLink href={`/websites/${websiteId}`}>Back to website</NavLink>
					</Button>
				}
			/>
			<WebsiteTabs id={websiteId} siteType={site.type} active="clone" />

			{site.type !== 'wordpress' ? (
				<Card title="Website cloning">
					<p className="text-sm text-muted-foreground">
						Managed website cloning is currently supported for WordPress websites.
					</p>
				</Card>
			) : (
				<form
					className="grid gap-5 lg:grid-cols-2"
					onSubmit={(event) => {
						event.preventDefault();
						cloneMut.mutate();
					}}
				>
					<Card title="Destination & domain">
						<div className="space-y-4">
							<FormField label="Target server">
								<SearchableSelect
									value={targetServerId}
									onChange={(e) => setTargetServerId(e.target.value)}
								>
									{targets.servers.map((srv) => (
										<option key={srv.id} value={srv.id}>
											{srv.name} ({srv.hostname})
											{srv.id === site.serverId ? ' — Current server' : ''}
										</option>
									))}
								</SearchableSelect>
							</FormField>
							{missingTargetDb && (
								<p role="alert" className="text-sm text-destructive">
									The selected target server does not have a ready MariaDB hosting
									instance.
								</p>
							)}
							<FormField label="Cloned website name">
								<Input
									className={INPUT_CLASS}
									required
									value={name}
									onChange={(e) => setName(e.target.value)}
								/>
							</FormField>
							<FormField label="Cloned website title">
								<Input
									className={INPUT_CLASS}
									value={title}
									onChange={(e) => setTitle(e.target.value)}
								/>
							</FormField>
							<FormField label="Target hostname">
								<Input
									className={INPUT_CLASS}
									required
									value={hostname}
									onChange={(e) => setHostname(e.target.value)}
								/>
							</FormField>
						</div>
					</Card>

					<Card title="Isolation & transfer method">
						<div className="space-y-4">
							<FormField label="Target environment kind">
								<SearchableSelect
									value={environmentKind}
									onChange={(e) =>
										setEnvironmentKind(e.target.value as WebsiteEnvironmentKind)
									}
								>
									<option value="production">Production</option>
									<option value="staging">Staging</option>
									<option value="development">Development</option>
								</SearchableSelect>
							</FormField>
							<div className="rounded-md border p-3 text-sm text-muted-foreground">
								{crossServer ? (
									<p>
										<strong>Cross-server clone:</strong> SysCraft exports a
										verified encrypted Restic snapshot from the source server to
										S3 and provisions the clone on the target server without
										exposing database ports.
									</p>
								) : (
									<p>
										<strong>Same-server clone:</strong> SysCraft provisions an
										independent database, user, and volume on the same host with
										fresh credentials and WordPress URL rewriting.
									</p>
								)}
							</div>
							{crossServer && (
								<FormField label="Portable S3 transfer repository">
									{missingS3Repo ? (
										<p role="alert" className="text-sm text-destructive">
											Cross-server cloning requires an initialized S3 backup
											repository configured on the source server.
										</p>
									) : (
										<SearchableSelect
											value={repositoryId}
											onChange={(e) => setRepositoryId(e.target.value)}
										>
											{targets.repositories.map((repo) => (
												<option key={repo.id} value={repo.id}>
													{repo.name} ({repo.bucket} · {repo.region})
												</option>
											))}
										</SearchableSelect>
									)}
								</FormField>
							)}
						</div>
					</Card>

					<div className="lg:col-span-2 flex items-center gap-3">
						<Button
							type="submit"
							disabled={cloneMut.isPending || missingTargetDb || missingS3Repo}
						>
							{cloneMut.isPending ? 'Starting clone...' : 'Clone website'}
						</Button>
						{cloneMut.error && <p role="alert">{cloneMut.error.message}</p>}
					</div>
				</form>
			)}
		</>
	);
}
