import { z } from 'zod';

export const websiteHostnameSchema = z
	.string()
	.trim()
	.max(1024)
	.transform((hostname, context) => {
		// Admit only a hostname before invoking the WHATWG IDNA conversion.
		if (/^[a-zA-Z0-9.\u0080-\u{10FFFF}-]+$/u.test(hostname)) {
			try {
				return new URL(`https://${hostname}/`).hostname.replace(/\.$/, '');
			} catch {
				// Report invalid IDNA through the same schema validation path.
			}
		}
		context.addIssue({ code: 'custom', message: 'Invalid hostname' });
		return z.NEVER;
	})
	.pipe(
		z
			.string()
			.regex(
				/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
			),
	);

export const repositoryPathSchema = z
	.string()
	.max(200)
	.refine(
		(value) => value === '.' || /^[a-zA-Z0-9_-]+(?:[./-][a-zA-Z0-9_-]+)*$/.test(value),
		'Use a relative repository path without parent traversal.',
	);
