// Fresh loopback-only HTTPS MinIO and private Restic repositories. No existing storage is accepted.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';

if (process.env.CI !== 'true') throw Error('Use CI=true for isolated backup storage tests');
const binary = process.env.SYSCRAFT_TEST_MINIO_BIN,
	restic = process.env.SYSCRAFT_RESTIC_BIN;
if (!binary?.startsWith('/') || !restic?.startsWith('/'))
	throw Error('Supply absolute paths to official MinIO and Restic executables');
const directory = await mkdtemp('/tmp/syscraft-backup-s3-'),
	root = realpathSync(directory),
	certs = join(root, 'certs');
await mkdir(certs, { mode: 0o700 });
async function command(executable: string, args: string[], env = process.env) {
	const child = spawn(executable, args, {
		env,
		stdio: ['ignore', 'pipe', 'pipe'],
		cwd: resolve(import.meta.dirname, '../..'),
	});
	let output = '';
	child.stdout.on('data', (value) => {
		output = (output + value).slice(-5000);
	});
	// OpenSSL key-generation progress can fill stderr and block the fixture.
	child.stderr.resume();
	const code = await new Promise<number | null>((done, reject) => {
		child.once('error', reject);
		child.once('exit', done);
	});
	if (code !== 0) throw Error(`Isolated backup fixture command failed (${code})`);
	return output;
}
const portServer = createServer();
await new Promise<void>((done) => portServer.listen(0, '127.0.0.1', done));
const port = (portServer.address() as { port: number }).port;
await new Promise<void>((done) => portServer.close(() => done()));
const access = randomBytes(16).toString('hex'),
	secret = randomBytes(32).toString('hex');
let service: ReturnType<typeof spawn> | undefined;
try {
	await writeFile(
		join(root, 'certificate.conf'),
		'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n',
		{ mode: 0o600 },
	);
	await command('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'1',
		'-config',
		join(root, 'certificate.conf'),
		'-keyout',
		join(certs, 'private.key'),
		'-out',
		join(certs, 'public.crt'),
	]);
	const ca = await readFile(join(certs, 'public.crt'));
	service = spawn(
		binary,
		[
			'server',
			'--address',
			`127.0.0.1:${port}`,
			'--console-address',
			'127.0.0.1:0',
			'--certs-dir',
			certs,
			join(root, 'data'),
		],
		{
			env: {
				...process.env,
				MINIO_ROOT_USER: access,
				MINIO_ROOT_PASSWORD: secret,
				MINIO_BROWSER: 'off',
			},
			stdio: 'ignore',
		},
	);
	let ready = false;
	for (let attempt = 0; attempt < 60; attempt++) {
		ready = await new Promise<boolean>((done) => {
			const req = request(
				`https://127.0.0.1:${port}/minio/health/live`,
				{ ca, timeout: 1000 },
				(res) => {
					res.resume();
					done(res.statusCode === 200);
				},
			);
			req.on('error', () => done(false));
			req.on('timeout', () => req.destroy());
			req.end();
		});
		if (ready) break;
		await new Promise((done) => setTimeout(done, 500));
	}
	if (!ready) throw Error('Isolated HTTPS MinIO did not become ready');
	const result = await command(
		'cargo',
		[
			'test',
			'--locked',
			'-p',
			'syscraft-agent',
			'--test',
			'backup_repository',
			'https_s3_repository',
			'--',
			'--ignored',
		],
		{
			...process.env,
			SYSCRAFT_RESTIC_BIN: restic,
			SYSCRAFT_BACKUP_CACERT: join(certs, 'public.crt'),
			SYSCRAFT_BACKUP_S3_TEST: 'disposable-https-minio',
			SYSCRAFT_BACKUP_S3_ENDPOINT: `https://127.0.0.1:${port}`,
			SYSCRAFT_BACKUP_S3_ACCESS: access,
			SYSCRAFT_BACKUP_S3_SECRET: secret,
		},
	);
	process.stdout.write(result.replaceAll(access, '[REDACTED]').replaceAll(secret, '[REDACTED]'));
} finally {
	if (service && service.exitCode === null) {
		service.kill('SIGTERM');
		await new Promise<void>((done) => {
			service!.once('exit', () => done());
			setTimeout(() => {
				service!.kill('SIGKILL');
				done();
			}, 3000).unref();
		});
	}
	await rm(directory, { recursive: true, force: true });
}
