// Pre-release: regenerate one fresh-install baseline, never an upgrade chain.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!existsSync('/.dockerenv'))
	throw new Error('Generate the schema inside the development container');
const root = resolve(import.meta.dirname, '..');
const temporary = await mkdtemp(join(tmpdir(), 'syscraft-schema-'));
try {
	await new Promise<void>((done, reject) => {
		const child = spawn(
			'bun',
			[
				'x',
				'drizzle-kit',
				'generate',
				'--dialect',
				'postgresql',
				'--schema',
				'./src/lib/server/db/schema.ts',
				'--out',
				temporary,
				'--name',
				'syscraft',
			],
			{ cwd: root, stdio: 'inherit' },
		);
		child.once('error', reject);
		child.once('exit', (code) =>
			code === 0 ? done() : reject(new Error('Schema generation failed')),
		);
	});
	const sqlFile = join(temporary, '0000_syscraft.sql');
	const statements = (await readFile(sqlFile, 'utf8'))
		.split('--> statement-breakpoint')
		.map((part) => part.trim())
		.filter(Boolean);
	const tables = statements.filter((part) => part.startsWith('CREATE TABLE'));
	const indexes = statements.filter((part) => /^CREATE (UNIQUE )?INDEX/.test(part));
	const foreignKeys = statements.filter((part) => part.startsWith('ALTER TABLE'));
	if (!tables.length || tables.length + indexes.length + foreignKeys.length !== statements.length)
		throw new Error('Unexpected generated SQL; existing baseline left untouched');
	// Composite foreign keys require their referenced unique indexes to exist first.
	await writeFile(
		sqlFile,
		[...tables, ...indexes, ...foreignKeys].join('\n--> statement-breakpoint\n') + '\n',
	);
	const journal = JSON.parse(await readFile(join(temporary, 'meta/_journal.json'), 'utf8'));
	if (journal.entries.length !== 1 || journal.entries[0].tag !== '0000_syscraft')
		throw new Error('Expected exactly one fresh-install baseline');
	for (const name of ['meta/_journal.json', 'meta/0000_snapshot.json']) {
		const file = join(temporary, name);
		await writeFile(
			file,
			JSON.stringify(JSON.parse(await readFile(file, 'utf8')), null, '\t') + '\n',
		);
	}
	let unchanged = false;
	try {
		const existingJournal = JSON.parse(
			await readFile(join(root, 'drizzle/meta/_journal.json'), 'utf8'),
		);
		const sqlFiles = (await readdir(join(root, 'drizzle'))).filter((name) =>
			name.endsWith('.sql'),
		);
		const snapshots = (await readdir(join(root, 'drizzle/meta'))).filter((name) =>
			name.endsWith('_snapshot.json'),
		);
		unchanged =
			existingJournal.entries.length === 1 &&
			existingJournal.entries[0].tag === '0000_syscraft' &&
			sqlFiles.length === 1 &&
			snapshots.length === 1 &&
			existsSync(join(root, 'drizzle/meta/0000_snapshot.json')) &&
			(await readFile(join(root, 'drizzle/0000_syscraft.sql'), 'utf8')) ===
				(await readFile(sqlFile, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	if (unchanged) {
		process.stdout.write('Fresh-install baseline is already current; no files changed.\n');
	} else {
		await rm(join(root, 'drizzle'), { recursive: true, force: true });
		await cp(temporary, join(root, 'drizzle'), { recursive: true });
	}
} finally {
	await rm(temporary, { recursive: true, force: true });
}
