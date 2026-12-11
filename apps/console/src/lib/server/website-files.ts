import '@tanstack/react-start/server-only';
import {
	MAX_WEBSITE_BINARY_UPLOAD_BYTES,
	type WebsiteFileEntry,
	type WebsiteFileList,
	type WebsiteFileMutation,
	type WebsiteFileRead,
	websiteDirPathSchema,
	websiteFileEntrySchema,
	websiteFileListSchema,
	websiteFileMutationSchema,
	websiteFileReadSchema,
	websiteFilesReadInputSchema,
} from '@syscraft/api-contract';
import { agentQuery, requestAgent } from './agent';
import { database } from './db';
import { auditEvents } from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { website } from './websites';

const SENSITIVE_BASENAMES = new Set(['wp-config.php', '.htaccess', '.user.ini']);

function isSensitivePath(path: string): boolean {
	const name = path.split('/').at(-1) ?? '';
	return SENSITIVE_BASENAMES.has(name);
}

async function activeWebsiteHost(websiteId: string) {
	const site = await website(websiteId);
	if (site.deletedAt || site.desiredState === 'deleted') {
		throw new ControlError('not_found');
	}
	const host = await server(site.serverId);
	return { site, host };
}

export async function listWebsiteFiles(
	websiteId: string,
	rawPath: string,
	requestId: string,
): Promise<WebsiteFileList> {
	const path = websiteDirPathSchema.parse(rawPath);
	const { host } = await activeWebsiteHost(websiteId);
	const qs = path ? `?op=list&path=${encodeURIComponent(path)}` : '?op=list';
	return agentQuery(
		host.endpointRef,
		`/api/v1/websites/${websiteId}/files${qs}`,
		websiteFileListSchema,
		requestId,
	);
}

export async function readWebsiteFile(
	raw: { websiteId: string; path: string; download?: boolean },
	requestId: string,
): Promise<WebsiteFileRead> {
	const input = websiteFilesReadInputSchema.parse(raw);
	const { host } = await activeWebsiteHost(input.websiteId);
	const op = input.download ? 'download' : 'read';
	return agentQuery(
		host.endpointRef,
		`/api/v1/websites/${input.websiteId}/files?op=${op}&path=${encodeURIComponent(input.path)}`,
		websiteFileReadSchema,
		requestId,
	);
}

export async function mutateWebsiteFile(
	raw: WebsiteFileMutation,
	actor: string,
	requestId: string,
): Promise<WebsiteFileEntry> {
	const input = websiteFileMutationSchema.parse(raw);
	const { host } = await activeWebsiteHost(input.websiteId);

	let agentPayload: Record<string, unknown>;
	switch (input.action) {
		case 'mkdir':
			agentPayload = { action: 'mkdir', path: input.path };
			break;
		case 'rename':
			if (
				(isSensitivePath(input.path) || isSensitivePath(input.newPath)) &&
				!input.allowSensitiveConfig
			) {
				throw new ControlError('validation_error');
			}
			agentPayload = {
				action: 'rename',
				path: input.path,
				new_path: input.newPath,
				allow_sensitive_config: input.allowSensitiveConfig,
			};
			break;
		case 'delete':
			if (isSensitivePath(input.path) && !input.allowSensitiveConfig) {
				throw new ControlError('validation_error');
			}
			agentPayload = {
				action: 'delete',
				path: input.path,
				allow_sensitive_config: input.allowSensitiveConfig,
			};
			break;
		case 'write_text':
			if (isSensitivePath(input.path) && !input.allowSensitiveConfig) {
				throw new ControlError('validation_error');
			}
			agentPayload = {
				action: 'write_text',
				path: input.path,
				content: input.content,
				...(input.expectedEtag ? { expected_etag: input.expectedEtag } : {}),
				allow_sensitive_config: input.allowSensitiveConfig,
			};
			break;
		case 'upload_base64': {
			if (isSensitivePath(input.path) && !input.allowSensitiveConfig) {
				throw new ControlError('validation_error');
			}
			const decoded = Buffer.from(input.contentBase64, 'base64');
			if (decoded.byteLength > MAX_WEBSITE_BINARY_UPLOAD_BYTES) {
				throw new ControlError('validation_error');
			}
			agentPayload = {
				action: 'upload_base64',
				path: input.path,
				content_base64: input.contentBase64,
				allow_sensitive_config: input.allowSensitiveConfig,
			};
			break;
		}
	}

	const rawResponse = await requestAgent(
		host.endpointRef,
		`/api/v1/websites/${input.websiteId}/files`,
		requestId,
		process.env,
		15000,
		{ body: JSON.stringify(agentPayload) },
	);
	const entry = websiteFileEntrySchema.parse(rawResponse);

	// Record audit event without ever logging file contents.
	await database()
		.db.insert(auditEvents)
		.values({
			id: crypto.randomUUID(),
			actor,
			action: `website.file.${input.action}`,
			resourceType: 'website',
			resourceId: input.websiteId,
			result: 'Succeeded',
			metadata: {
				path: input.path,
				...('newPath' in input ? { newPath: input.newPath } : {}),
			},
		});

	return entry;
}
