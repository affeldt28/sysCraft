import { z } from 'zod';

export const packageJobActionSchema = z.enum([
	'upgrade',
	'security',
	'upgrade_package',
	'install',
	'remove',
]);

export const hostPackageNameSchema = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9+._-]{0,127}$/)
	.refine((name) => !/(?:[+-]|\.rpm|\.deb)$/.test(name));

export const packageJobRequestSchema = z
	.object({
		action: packageJobActionSchema,
		serverId: z.uuid().optional(),
		package: hostPackageNameSchema.optional(),
		window: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).strict().optional(),
	})
	.strict()
	.superRefine((request, context) => {
		const packageChange =
			request.action === 'install' ||
			request.action === 'remove' ||
			request.action === 'upgrade_package';
		if (packageChange ? !request.serverId || !request.package : request.package !== undefined) {
			context.addIssue({
				code: 'custom',
				message: 'Select a server and enter an exact package name.',
			});
		}
	});
export type PackageJobRequest = z.infer<typeof packageJobRequestSchema>;
