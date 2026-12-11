import { z } from 'zod';

const MAX_PATH_LENGTH = 512;
const MAX_PATH_DEPTH = 32;
export const MAX_WEBSITE_TEXT_FILE_BYTES = 512 * 1024;
export const MAX_WEBSITE_BINARY_UPLOAD_BYTES = 1024 * 1024;

export function isValidWebsiteRelativePath(raw: string, allowEmpty: boolean): boolean {
	if (raw.length > MAX_PATH_LENGTH || raw.startsWith('/')) return false;
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code < 0x20 || code === 0x7f || raw[i] === '\\') return false;
	}
	if (raw === '') return allowEmpty;
	const segments = raw.split('/');
	if (segments.length > MAX_PATH_DEPTH) return false;
	return segments.every((s) => s.length > 0 && s.length <= 255 && s !== '.' && s !== '..');
}

export const websiteFilePathSchema = z
	.string()
	.min(1)
	.max(MAX_PATH_LENGTH)
	.refine(
		(v) => isValidWebsiteRelativePath(v, false),
		'Use a safe relative file path inside managed website storage.',
	);

export const websiteDirPathSchema = z
	.string()
	.max(MAX_PATH_LENGTH)
	.refine(
		(v) => isValidWebsiteRelativePath(v, true),
		'Use a safe relative directory path inside managed website storage.',
	);

export const websiteFileEntrySchema = z.object({
	name: z.string(),
	path: z.string(),
	kind: z.enum(['file', 'directory']),
	size: z.number().nonnegative(),
	modified_at: z.number().nullable(),
	etag: z.string().nullable(),
	writable: z.boolean(),
	sensitive: z.boolean(),
});
export type WebsiteFileEntry = z.infer<typeof websiteFileEntrySchema>;

export const websiteFileListSchema = z.object({
	website_id: z.string(),
	path: z.string(),
	entries: z.array(websiteFileEntrySchema),
	truncated: z.boolean(),
});
export type WebsiteFileList = z.infer<typeof websiteFileListSchema>;

export const websiteFileReadSchema = z.object({
	website_id: z.string(),
	path: z.string(),
	encoding: z.enum(['utf-8', 'base64']),
	content: z.string(),
	size: z.number().nonnegative(),
	etag: z.string(),
	sensitive: z.boolean(),
});
export type WebsiteFileRead = z.infer<typeof websiteFileReadSchema>;

export const websiteFilesReadInputSchema = z
	.object({
		websiteId: z.uuid(),
		path: websiteFilePathSchema,
		download: z.boolean().default(false),
	})
	.strict();

export const websiteFilesListInputSchema = z
	.object({
		websiteId: z.uuid(),
		path: websiteDirPathSchema.default(''),
	})
	.strict();

export const websiteFileMutationSchema = z.discriminatedUnion('action', [
	z
		.object({
			websiteId: z.uuid(),
			action: z.literal('mkdir'),
			path: websiteFilePathSchema,
		})
		.strict(),
	z
		.object({
			websiteId: z.uuid(),
			action: z.literal('rename'),
			path: websiteFilePathSchema,
			newPath: websiteFilePathSchema,
			allowSensitiveConfig: z.boolean().default(false),
		})
		.strict(),
	z
		.object({
			websiteId: z.uuid(),
			action: z.literal('delete'),
			path: websiteFilePathSchema,
			allowSensitiveConfig: z.boolean().default(false),
		})
		.strict(),
	z
		.object({
			websiteId: z.uuid(),
			action: z.literal('write_text'),
			path: websiteFilePathSchema,
			content: z
				.string()
				.refine((v) => !v.includes('\0'), 'Null bytes are not allowed in text files.')
				.refine(
					(v) => new TextEncoder().encode(v).byteLength <= MAX_WEBSITE_TEXT_FILE_BYTES,
					'Text file content exceeds the 512 KiB limit.',
				),
			expectedEtag: z.string().max(128).optional(),
			allowSensitiveConfig: z.boolean().default(false),
		})
		.strict(),
	z
		.object({
			websiteId: z.uuid(),
			action: z.literal('upload_base64'),
			path: websiteFilePathSchema,
			contentBase64: z.string().min(1).max(1_450_000),
			allowSensitiveConfig: z.boolean().default(false),
		})
		.strict(),
]);
export type WebsiteFileMutation = z.infer<typeof websiteFileMutationSchema>;
