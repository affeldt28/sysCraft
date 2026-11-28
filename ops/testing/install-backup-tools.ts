// Install pinned official tools into an explicitly selected temporary test directory.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const directory = process.env.SYSCRAFT_TEST_BACKUP_TOOLS;
if (!directory || !isAbsolute(directory))
	throw Error('Set SYSCRAFT_TEST_BACKUP_TOOLS to an absolute temporary test directory');
const platform =
	process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : null;
const architecture = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null;
if (!platform || !architecture) throw Error('Unsupported test tool platform');
await mkdir(directory, { recursive: true, mode: 0o700 });
async function download(url: string) {
	const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
	if (!response.ok) throw Error('Official backup tool download failed');
	return new Uint8Array(await response.arrayBuffer());
}
const resticName = `restic_0.19.1_${platform}_${architecture}.bz2`,
	resticURL = 'https://github.com/restic/restic/releases/download/v0.19.1/';
const sums = new TextDecoder().decode(await download(`${resticURL}SHA256SUMS`));
const compressed = await download(`${resticURL}${resticName}`);
const expected = sums
	.split('\n')
	.find((line) => line.trim().endsWith(resticName))
	?.split(/\s+/)[0];
if (createHash('sha256').update(compressed).digest('hex') !== expected)
	throw Error('Restic checksum mismatch');
const compressedPath = join(directory, 'restic.bz2');
await writeFile(compressedPath, compressed, { mode: 0o600 });
const output = await new Promise<Uint8Array>((done, reject) => {
	const child = spawn(
		'python3',
		[
			'-c',
			'import bz2,sys; sys.stdout.buffer.write(bz2.open(sys.argv[1], "rb").read())',
			compressedPath,
		],
		{
			stdio: ['ignore', 'pipe', 'ignore'],
		},
	);
	const chunks: Buffer[] = [];
	child.stdout.on('data', (chunk) => chunks.push(chunk));
	child.once('error', reject);
	child.once('exit', (code) =>
		code === 0 ? done(Buffer.concat(chunks)) : reject(Error('Restic extraction failed')),
	);
});
await writeFile(join(directory, 'restic'), output, { mode: 0o700 });
const minioName = `minio.${platform}-${architecture}.RELEASE.2025-09-07T16-13-09Z`,
	minioURL = 'https://github.com/minio/minio/releases/download/RELEASE.2025-09-07T16-13-09Z/';
const minioSums = new TextDecoder().decode(await download(`${minioURL}${minioName}.sha256sum`));
const minio = await download(`${minioURL}${minioName}`);
if (createHash('sha256').update(minio).digest('hex') !== minioSums.trim().split(/\s+/)[0])
	throw Error('MinIO checksum mismatch');
await writeFile(join(directory, 'minio'), minio, { mode: 0o700 });
process.stdout.write('Pinned Restic and MinIO test tools verified and installed.\n');
