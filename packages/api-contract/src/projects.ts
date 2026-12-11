import { z } from 'zod';
import { phpVersionSchema } from './websites';

export const projectStatusSchema = z.enum(['active', 'suspended']);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const projectSlugSchema = z
	.string()
	.trim()
	.min(1)
	.max(63)
	.regex(
		/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
		'Project slug must contain only lowercase letters, numbers, and hyphens.',
	);

export const projectCreateSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		slug: projectSlugSchema.optional(),
		description: z.string().max(500).default(''),
		serverId: z.uuid(),
	})
	.strict();
export type ProjectCreate = z.infer<typeof projectCreateSchema>;

export const projectUpdateSchema = z
	.object({
		id: z.uuid(),
		name: z.string().trim().min(1).max(100).optional(),
		description: z.string().max(500).optional(),
		serverId: z.uuid().optional(),
		status: projectStatusSchema.optional(),
		defaultPhpVersion: phpVersionSchema.nullable().optional(),
	})
	.strict();
export type ProjectUpdate = z.infer<typeof projectUpdateSchema>;

export const publicProjectSchema = z.object({
	id: z.uuid(),
	name: z.string(),
	slug: z.string(),
	description: z.string(),
	serverId: z.uuid(),
	serverName: z.string().optional(),
	status: projectStatusSchema,
	defaultPhpVersion: phpVersionSchema.nullable().optional(),
	domainCount: z.number().int().nonnegative(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PublicProject = z.infer<typeof publicProjectSchema>;
