import { checkRelease, installedRef } from './releases';

try {
	const ref = await installedRef();
	if (!ref) throw new Error('Release checks require an installer-managed installation.');
	const release = await checkRelease(ref);
	if (process.argv[2] === '--tag') {
		if (release) process.stdout.write(`${release.tag}\n`);
	} else if (release) {
		process.stdout.write(
			`GitHub release ${release.tag} is available (installed: ${ref}).\n` +
				`${release.url}\nRun sudo syscraft update ${release.tag} to install it.\n`,
		);
	} else {
		process.stdout.write(`No newer stable GitHub release found (installed: ${ref}).\n`);
	}
} catch (error) {
	process.stderr.write(`SysCraft release check failed: ${error}\n`);
	process.exitCode = 1;
}
