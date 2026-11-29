import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function verifyAcme(
	docker: (args: string[]) => Promise<string>,
	directory: string,
	proxy: string,
	wordpress: string,
	hostname: string,
) {
	const network = 'syscraft-acme-test';
	const authority = 'syscraft-acme-authority';
	const edge = 'syscraft-acme-edge';
	const caPath = '/var/lib/traefik/pebble-api.crt';
	const cert = join(directory, 'pebble-api.crt');
	const key = join(directory, 'pebble-api.key');
	const config = join(directory, 'pebble.json');
	const root = join(directory, 'pebble-root.crt');
	const api = `https://${authority}:14000/dir`;
	const result = spawnSync('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'2',
		'-subj',
		`/CN=${authority}`,
		'-addext',
		`subjectAltName=DNS:${authority}`,
		'-keyout',
		key,
		'-out',
		cert,
	]);
	assert.equal(result.status, 0, 'Generate the isolated CA API certificate');
	await writeFile(
		config,
		JSON.stringify({
			pebble: {
				listenAddress: '0.0.0.0:14000',
				managementListenAddress: '0.0.0.0:15000',
				certificate: '/test/api.crt',
				privateKey: '/test/api.key',
				httpPort: 8080,
				tlsPort: 8443,
				profiles: {
					default: {
						description: 'Short-lived integration certificate',
						validityPeriod: 600,
					},
				},
			},
		}),
	);
	const [original] = JSON.parse(await docker(['inspect', proxy]));
	const args: string[] = original.Config.Cmd;
	assert(args.some((arg) => arg.endsWith('.httpchallenge.entrypoint=web')));
	const caArgument = args.find((arg) =>
		arg.startsWith('--certificatesresolvers.syscraft.acme.caserver='),
	);
	assert(caArgument);
	const [site] = JSON.parse(await docker(['inspect', wordpress]));
	const siteNetwork = Object.keys(original.NetworkSettings.Networks).find(
		(name) => name in site.NetworkSettings.Networks,
	);
	assert(siteNetwork, 'Managed WordPress and its ingress share a network');
	await docker(['network', 'create', '--internal', network]);
	await docker([
		'create',
		'--name',
		authority,
		'--network',
		network,
		'-e',
		'PEBBLE_VA_NOSLEEP=1',
		'-e',
		'PEBBLE_WFE_NONCEREJECT=0',
		'ghcr.io/letsencrypt/pebble:2.10.1',
		'-config',
		'/test/pebble.json',
		'-dnsserver',
		'127.0.0.11:53',
	]);
	await docker(['cp', config, `${authority}:/test/pebble.json`]);
	await docker(['cp', cert, `${authority}:/test/api.crt`]);
	await docker(['cp', key, `${authority}:/test/api.key`]);
	await docker(['start', authority]);
	await docker(['network', 'connect', network, wordpress]);
	await docker(['cp', cert, `${wordpress}:/tmp/pebble-api.crt`]);
	const readRoot = await docker([
		'exec',
		wordpress,
		'php',
		'-r',
		`$ctx=stream_context_create(['ssl'=>['cafile'=>'/tmp/pebble-api.crt']]); for ($i=0;$i<30;$i++) { $pem=@file_get_contents('https://${authority}:15000/roots/0',false,$ctx); if ($pem) { echo $pem; exit; } sleep(1); } exit(1);`,
	]);
	assert.match(readRoot, /BEGIN CERTIFICATE/);
	await writeFile(root, readRoot);
	await docker(['cp', root, `${wordpress}:/tmp/pebble-root.crt`]);
	await docker(['cp', cert, `${proxy}:${caPath}`]);

	// Reuse the agent's exact routes and static flags with a harness-only CA override.
	// Stop the original before giving the clone access to its writable storage.
	await docker(['stop', proxy]);
	await docker([
		'create',
		'--name',
		edge,
		'--network',
		network,
		'--network-alias',
		hostname,
		'--volumes-from',
		proxy,
		original.Config.Image,
		...args.map((arg) =>
			arg === caArgument ? `--certificatesresolvers.syscraft.acme.caserver=${api}` : arg,
		),
		`--certificatesresolvers.syscraft.acme.cacertificates=${caPath}`,
	]);
	await docker(['network', 'connect', siteNetwork, edge]);
	await docker(['start', edge]);
	async function awaitCertificate(previous = '') {
		for (let attempt = 0; attempt < 60; attempt++) {
			const serial = (
				await docker([
					'exec',
					wordpress,
					'php',
					'-r',
					`$ctx=stream_context_create(['ssl'=>['cafile'=>'/tmp/pebble-root.crt','peer_name'=>'${hostname}','capture_peer_cert'=>true]]); $sock=@stream_socket_client('tls://${hostname}:8443',$errno,$errstr,2,STREAM_CLIENT_CONNECT,$ctx); if ($sock) { echo openssl_x509_parse(stream_context_get_params($sock)['options']['ssl']['peer_certificate'])['serialNumberHex']; }`,
				])
			).trim();
			if (/^[A-Fa-f0-9]+$/.test(serial) && serial !== previous) return serial;
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		throw Error(
			`Certificate unavailable or unchanged after restart\n${await docker(['logs', '--tail', '35', edge])}\n${await docker(['logs', '--tail', '35', authority])}`,
		);
	}
	const issued = await awaitCertificate();
	async function checkWordPress() {
		const status = await docker([
			'exec',
			wordpress,
			'php',
			'-r',
			`$ctx=stream_context_create(['ssl'=>['cafile'=>'/tmp/pebble-root.crt'],'http'=>['header'=>'Host: ${hostname}','follow_location'=>0,'ignore_errors'=>true]]); $body=file_get_contents('https://${hostname}:8443/wp-login.php',false,$ctx); if ($body && str_contains($body,'loginform')) echo $http_response_header[0];`,
		]);
		assert.match(status, /^HTTP\/\S+ 200\b/);
	}
	await checkWordPress();
	// Confirm the same leaf is served from storage while the authority is offline.
	await docker(['network', 'disconnect', network, authority]);
	await docker(['restart', edge]);
	assert.equal(await awaitCertificate(), issued);
	await checkWordPress();
	// The short-lived leaf is already within Traefik's renewal window.
	await docker(['network', 'connect', network, authority]);
	await docker(['restart', edge]);
	await awaitCertificate(issued);
	await checkWordPress();
	const invalidRoute = join(directory, 'invalid-route.yaml');
	await writeFile(invalidRoute, 'http: [\n');
	await docker(['cp', invalidRoute, `${edge}:/etc/traefik/dynamic/invalid-route.yaml`]);
	let rejected = false;
	for (let attempt = 0; attempt < 20; attempt++) {
		const logs = await docker(['logs', '--tail', '25', edge]);
		if (/invalid-route\.yaml/.test(logs) && /yaml:/.test(logs)) {
			rejected = true;
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	assert(rejected, 'Traefik observed and rejected the invalid configuration');
	await checkWordPress();
	process.stdout.write(
		'Pebble HTTP-01 issuance, trusted WordPress HTTPS, and renewal after restart passed.\n',
	);
}
