import { MAX_WEBSITE_BINARY_UPLOAD_BYTES, type WebsiteFileEntry } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	ErrorState,
	FormField,
	Modal,
	PageHeader,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WebsiteTabs } from '@/components/website-tabs';
import { unwrap } from '@/lib/providers';
import { getWebsiteFiles, mutateWebsiteFile, readWebsiteFile } from '@/lib/website-files.functions';
import { getWebsite } from '@/lib/websites.functions';
import { m } from '@/paraglide/messages';

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(b64);
	const buf = new ArrayBuffer(binary.length);
	const out = new Uint8Array(buf);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

export function WebsiteFilesTab({ id }: { id: string }) {
	const cache = useQueryClient();
	const siteQuery = useQuery({
		queryKey: ['website', id],
		queryFn: async () => unwrap(await getWebsite({ data: id })),
	});

	const [currentDir, setCurrentDir] = useState('');
	const filesQuery = useQuery({
		queryKey: ['website-files', id, currentDir],
		queryFn: async () =>
			unwrap(await getWebsiteFiles({ data: { websiteId: id, path: currentDir } })),
	});

	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const [folderName, setFolderName] = useState('');
	const [uploadError, setUploadError] = useState('');
	const [editorOpen, setEditorOpen] = useState(false);
	const [editPath, setEditPath] = useState('');
	const [editInitialPath, setEditInitialPath] = useState('');
	const [editContent, setEditContent] = useState('');
	const [editInitialContent, setEditInitialContent] = useState('');
	const [editEtag, setEditEtag] = useState<string | undefined>(undefined);
	const [editSensitive, setEditSensitive] = useState(false);
	const [ackSensitiveEdit, setAckSensitiveEdit] = useState(false);
	const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

	const isEditorDirty =
		editorOpen && (editContent !== editInitialContent || editPath !== editInitialPath);

	useEffect(() => {
		if (!isEditorDirty) return;
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', handleBeforeUnload);
		return () => window.removeEventListener('beforeunload', handleBeforeUnload);
	}, [isEditorDirty]);

	function requestCloseEditor() {
		if (isEditorDirty) {
			setDiscardConfirmOpen(true);
			return;
		}
		setDiscardConfirmOpen(false);
		setEditorOpen(false);
	}

	const [renameTarget, setRenameTarget] = useState<WebsiteFileEntry | null>(null);
	const [renamePath, setRenamePath] = useState('');
	const [ackSensitiveRename, setAckSensitiveRename] = useState(false);

	const [deleteTarget, setDeleteTarget] = useState<WebsiteFileEntry | null>(null);
	const [ackSensitiveDelete, setAckSensitiveDelete] = useState(false);

	const createDir = useMutation({
		mutationFn: async () => {
			const clean = folderName.trim().replace(/^\/+|\/+$/g, '');
			const fullPath = currentDir ? `${currentDir}/${clean}` : clean;
			return unwrap(
				await mutateWebsiteFile({
					data: { websiteId: id, action: 'mkdir', path: fullPath },
				}),
			);
		},
		onSuccess: () => {
			setFolderName('');
			return cache.invalidateQueries({ queryKey: ['website-files', id, currentDir] });
		},
	});

	const openEditor = useMutation({
		mutationFn: async (entry: WebsiteFileEntry) =>
			unwrap(
				await readWebsiteFile({
					data: { websiteId: id, path: entry.path, download: false },
				}),
			),
		onSuccess: (file) => {
			setEditPath(file.path);
			setEditInitialPath(file.path);
			setEditContent(file.content);
			setEditInitialContent(file.content);
			setEditEtag(file.etag);
			setEditSensitive(
				file.sensitive ||
					['wp-config.php', '.htaccess', '.user.ini'].includes(
						file.path.split('/').at(-1) ?? '',
					),
			);
			setAckSensitiveEdit(false);
			setDiscardConfirmOpen(false);
			setEditorOpen(true);
		},
	});

	const saveText = useMutation({
		mutationFn: async () =>
			unwrap(
				await mutateWebsiteFile({
					data: {
						websiteId: id,
						action: 'write_text',
						path: editPath.trim(),
						content: editContent,
						...(editEtag ? { expectedEtag: editEtag } : {}),
						allowSensitiveConfig: ackSensitiveEdit,
					},
				}),
			),
		onSuccess: () => {
			setDiscardConfirmOpen(false);
			setEditorOpen(false);
			return cache.invalidateQueries({ queryKey: ['website-files', id, currentDir] });
		},
	});

	const uploadFile = useMutation({
		mutationFn: async ({ path, b64 }: { path: string; b64: string }) =>
			unwrap(
				await mutateWebsiteFile({
					data: {
						websiteId: id,
						action: 'upload_base64',
						path,
						contentBase64: b64,
						allowSensitiveConfig: false,
					},
				}),
			),
		onSuccess: () => cache.invalidateQueries({ queryKey: ['website-files', id, currentDir] }),
	});

	const downloadFile = useMutation({
		mutationFn: async (entry: WebsiteFileEntry) => {
			const res = unwrap(
				await readWebsiteFile({
					data: { websiteId: id, path: entry.path, download: true },
				}),
			);
			const blob = new Blob([base64ToBytes(res.content)], {
				type: 'application/octet-stream',
			});
			const url = URL.createObjectURL(blob);
			const link = document.createElement('a');
			link.href = url;
			link.download = entry.name;
			document.body.appendChild(link);
			link.click();
			link.remove();
			URL.revokeObjectURL(url);
		},
	});

	const submitRename = useMutation({
		mutationFn: async () => {
			if (!renameTarget) return;
			return unwrap(
				await mutateWebsiteFile({
					data: {
						websiteId: id,
						action: 'rename',
						path: renameTarget.path,
						newPath: renamePath.trim(),
						allowSensitiveConfig: ackSensitiveRename,
					},
				}),
			);
		},
		onSuccess: () => {
			setRenameTarget(null);
			setAckSensitiveRename(false);
			return cache.invalidateQueries({ queryKey: ['website-files', id, currentDir] });
		},
	});

	const confirmDelete = useMutation({
		mutationFn: async () => {
			if (!deleteTarget) return;
			return unwrap(
				await mutateWebsiteFile({
					data: {
						websiteId: id,
						action: 'delete',
						path: deleteTarget.path,
						allowSensitiveConfig: ackSensitiveDelete,
					},
				}),
			);
		},
		onSuccess: () => {
			setDeleteTarget(null);
			setAckSensitiveDelete(false);
			return cache.invalidateQueries({ queryKey: ['website-files', id, currentDir] });
		},
	});

	async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
		setUploadError('');
		const file = event.target.files?.[0];
		event.target.value = '';
		if (!file) return;
		if (file.size > MAX_WEBSITE_BINARY_UPLOAD_BYTES) {
			setUploadError(m.files_err_upload_limit());
			return;
		}
		const buf = await file.arrayBuffer();
		const targetPath = currentDir ? `${currentDir}/${file.name}` : file.name;
		uploadFile.mutate({ path: targetPath, b64: bytesToBase64(new Uint8Array(buf)) });
	}

	const site = siteQuery.data;

	const segments = currentDir ? currentDir.split('/') : [];
	const rows = (filesQuery.data?.entries ?? []).map((entry) => ({ ...entry, id: entry.path }));
	const isEditingSensitive =
		editSensitive ||
		['wp-config.php', '.htaccess', '.user.ini'].includes(editPath.split('/').at(-1) ?? '');

	return (
		<>
			<PageHeader
				title={site ? m.files_title_named({ name: site.name }) : m.files_default_title()}
				description={site ? m.files_desc({ domain: site.primaryDomain }) : undefined}
			>
				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							const initialPath = currentDir ? `${currentDir}/` : '';
							setEditPath(initialPath);
							setEditInitialPath(initialPath);
							setEditContent('');
							setEditInitialContent('');
							setEditEtag(undefined);
							setEditSensitive(false);
							setAckSensitiveEdit(false);
							setDiscardConfirmOpen(false);
							setEditorOpen(true);
						}}
					>
						{m.files_new_file()}
					</Button>
					<Button
						type="button"
						variant="outline"
						disabled={uploadFile.isPending}
						onClick={() => fileInputRef.current?.click()}
					>
						{uploadFile.isPending ? m.files_uploading() : m.files_upload_file()}
					</Button>
					<input
						ref={fileInputRef}
						type="file"
						tabIndex={-1}
						aria-hidden="true"
						className="sr-only"
						onChange={handleFileSelect}
					/>
				</div>
			</PageHeader>
			<WebsiteTabs id={id} siteType={site?.type} active="files" />

			{(siteQuery.error ||
				filesQuery.error ||
				createDir.error ||
				openEditor.error ||
				saveText.error ||
				uploadFile.error ||
				downloadFile.error ||
				submitRename.error ||
				confirmDelete.error ||
				uploadError) && (
				<ErrorState
					error={
						uploadError ||
						siteQuery.error ||
						filesQuery.error ||
						createDir.error ||
						openEditor.error ||
						saveText.error ||
						uploadFile.error ||
						downloadFile.error ||
						submitRename.error ||
						confirmDelete.error
					}
					className="mb-4"
				/>
			)}

			<Card title={m.files_card_title()} className="mb-5">
				<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
					<nav
						aria-label={m.files_breadcrumb_aria()}
						className="flex flex-wrap items-center gap-1 text-sm"
					>
						<Button type="button" variant="outline" onClick={() => setCurrentDir('')}>
							{m.files_site_root()}
						</Button>
						{segments.map((seg, idx) => {
							const target = segments.slice(0, idx + 1).join('/');
							return (
								<Button
									key={target}
									type="button"
									variant="outline"
									onClick={() => setCurrentDir(target)}
								>
									/ {seg}
								</Button>
							);
						})}
					</nav>

					<form
						className="flex items-center gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							createDir.mutate();
						}}
					>
						<Input
							value={folderName}
							onChange={(e) => setFolderName(e.target.value)}
							placeholder={m.files_new_folder_placeholder()}
							aria-label={m.files_new_folder_placeholder()}
							required
						/>
						<Button type="submit" variant="outline" disabled={createDir.isPending}>
							{m.files_create_folder()}
						</Button>
					</form>
				</div>

				<DataTable
					rows={rows}
					empty={m.files_empty_dir()}
					columns={[
						{
							key: 'name',
							label: m.common_name(),
							value: (row) => row.name,
							render: (row) => (
								<div className="flex items-center gap-2">
									{row.kind === 'directory' ? (
										<Button
											type="button"
											variant="ghost"
											className="h-auto p-0 font-medium underline hover:bg-transparent"
											onClick={() => setCurrentDir(row.path)}
										>
											{row.name}/
										</Button>
									) : (
										<span className="font-mono text-xs">{row.name}</span>
									)}
									{row.sensitive && <Badge status="Protected" />}
								</div>
							),
						},
						{
							key: 'kind',
							label: m.common_type(),
							value: (row) =>
								row.kind === 'directory'
									? m.files_kind_directory()
									: m.files_kind_file(),
						},
						{
							key: 'size',
							label: m.files_col_size(),
							value: (row) => (row.kind === 'directory' ? '—' : `${row.size} B`),
						},
						{
							key: 'actions',
							label: m.common_actions(),
							value: () => '',
							render: (row) => (
								<div className="flex flex-wrap gap-2">
									{row.kind === 'file' && (
										<>
											<Button
												type="button"
												variant="outline"
												onClick={() => openEditor.mutate(row)}
											>
												{m.files_edit()}
											</Button>
											<Button
												type="button"
												variant="outline"
												onClick={() => downloadFile.mutate(row)}
											>
												{m.files_download()}
											</Button>
										</>
									)}
									<Button
										type="button"
										variant="outline"
										onClick={() => {
											setRenameTarget(row);
											setRenamePath(row.path);
											setAckSensitiveRename(false);
										}}
									>
										{m.fleet_rename()}
									</Button>
									<Button
										type="button"
										variant="outline"
										onClick={() => {
											setDeleteTarget(row);
											setAckSensitiveDelete(false);
										}}
									>
										{m.common_delete()}
									</Button>
								</div>
							),
						},
					]}
				/>
			</Card>

			<Modal
				open={editorOpen}
				onOpenChange={(open) => {
					if (!open) requestCloseEditor();
					else setEditorOpen(true);
				}}
				title={
					editEtag
						? m.files_modal_edit_title({ path: editPath })
						: m.files_modal_create_title()
				}
				description={m.files_modal_edit_desc()}
			>
				<form
					className="space-y-4"
					onSubmit={(e) => {
						e.preventDefault();
						saveText.mutate();
					}}
				>
					<FormField label={m.files_field_rel_path()}>
						<Input
							required
							readOnly={Boolean(editEtag)}
							value={editPath}
							onChange={(e) => setEditPath(e.target.value)}
							placeholder="wp-content/custom.css"
						/>
					</FormField>
					<FormField label={m.files_field_content()}>
						<textarea
							className="min-h-64 w-full rounded-md border border-input bg-background p-3 font-mono text-xs"
							value={editContent}
							onChange={(e) => setEditContent(e.target.value)}
						/>
					</FormField>
					{isEditingSensitive && (
						<label className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-surface p-3 text-xs">
							<Input
								type="checkbox"
								className="mt-0.5 h-4 w-4"
								checked={ackSensitiveEdit}
								onChange={(e) => setAckSensitiveEdit(e.target.checked)}
							/>
							<span>{m.files_ack_sensitive_edit({ path: editPath })}</span>
						</label>
					)}
					{discardConfirmOpen && (
						<div
							role="alert"
							className="space-y-3 rounded-md border border-warning/30 bg-warning-surface p-3 text-xs"
						>
							<p>{m.files_unsaved_prompt()}</p>
							<div className="flex justify-end gap-2">
								<Button
									type="button"
									variant="outline"
									onClick={() => setDiscardConfirmOpen(false)}
								>
									{m.files_keep_editing()}
								</Button>
								<Button
									type="button"
									onClick={() => {
										setDiscardConfirmOpen(false);
										setEditorOpen(false);
									}}
								>
									{m.files_discard_changes()}
								</Button>
							</div>
						</div>
					)}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" onClick={requestCloseEditor}>
							{m.common_cancel()}
						</Button>
						<Button
							type="submit"
							disabled={
								saveText.isPending ||
								!editPath.trim() ||
								(isEditingSensitive && !ackSensitiveEdit)
							}
						>
							{saveText.isPending ? m.common_saving() : m.files_save_file()}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(renameTarget)}
				onOpenChange={(open) => {
					if (!open) setRenameTarget(null);
				}}
				title={m.files_rename_title()}
			>
				{renameTarget && (
					<form
						className="space-y-4"
						onSubmit={(e) => {
							e.preventDefault();
							submitRename.mutate();
						}}
					>
						<FormField label={m.files_new_rel_path()}>
							<Input
								required
								value={renamePath}
								onChange={(e) => setRenamePath(e.target.value)}
							/>
						</FormField>
						{renameTarget.sensitive && (
							<label className="flex items-center gap-2 text-xs">
								<Input
									type="checkbox"
									className="h-4 w-4"
									checked={ackSensitiveRename}
									onChange={(e) => setAckSensitiveRename(e.target.checked)}
								/>
								{m.files_ack_sensitive_rename()}
							</label>
						)}
						<div className="flex justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => setRenameTarget(null)}
							>
								{m.common_cancel()}
							</Button>
							<Button
								type="submit"
								disabled={
									submitRename.isPending ||
									(renameTarget.sensitive && !ackSensitiveRename)
								}
							>
								{m.fleet_rename()}
							</Button>
						</div>
					</form>
				)}
			</Modal>

			<Modal
				open={Boolean(deleteTarget)}
				onOpenChange={(open) => {
					if (!open) setDeleteTarget(null);
				}}
				title={m.files_delete_title()}
				description={m.files_delete_desc()}
			>
				{deleteTarget && (
					<div className="space-y-4 text-sm">
						<p>
							{m.files_delete_prompt_prefix()}
							<code>{deleteTarget.path}</code>?
						</p>
						{deleteTarget.sensitive && (
							<label className="flex items-center gap-2 text-xs">
								<Input
									type="checkbox"
									className="h-4 w-4"
									checked={ackSensitiveDelete}
									onChange={(e) => setAckSensitiveDelete(e.target.checked)}
								/>
								{m.files_ack_sensitive_delete()}
							</label>
						)}
						<div className="flex justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => setDeleteTarget(null)}
							>
								{m.common_cancel()}
							</Button>
							<Button
								type="button"
								disabled={
									confirmDelete.isPending ||
									(deleteTarget.sensitive && !ackSensitiveDelete)
								}
								onClick={() => confirmDelete.mutate()}
							>
								{m.files_confirm_delete()}
							</Button>
						</div>
					</div>
				)}
			</Modal>
		</>
	);
}
