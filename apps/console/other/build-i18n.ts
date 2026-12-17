import { resolve } from 'node:path';
import {
	type CompilerOptions,
	compile,
	type ParaglideVitePluginOptions,
} from '@inlang/paraglide-js';

export const paraglideSharedOptions = {
	strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
	cookieName: 'syscraft-locale',
	emitTsDeclarations: true,
} satisfies Omit<CompilerOptions, 'project' | 'outdir'> &
	Omit<ParaglideVitePluginOptions, 'project' | 'outdir'>;

if (import.meta.main) {
	const consoleRoot = resolve(import.meta.dirname, '..');
	await compile({
		project: resolve(consoleRoot, 'project.inlang'),
		outdir: resolve(consoleRoot, 'src/paraglide'),
		...paraglideSharedOptions,
	});
}
