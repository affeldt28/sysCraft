import '@tanstack/react-start/server-only';
import { BlockList, isIP } from 'node:net';
import { connect } from 'node:tls';

const nonPublic = new BlockList();
for (const [address, bits] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['168.63.129.16', 32],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.168.0.0', 16],
	['192.88.99.0', 24],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3],
] as const)
	nonPublic.addSubnet(address, bits);
for (const [address, bits] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20],
] as const)
	nonPublic.addSubnet(address, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function publicTlsAddress(address: string) {
	switch (isIP(address)) {
		case 4:
			return !nonPublic.check(address);
		case 6:
			return (
				!address.includes('%') &&
				globalV6.check(address, 'ipv6') &&
				!nonPublic.check(address, 'ipv6')
			);
		default:
			return false;
	}
}

type CertificateProbe = {
	address: string;
	status: 'active' | 'expiring' | 'expired' | 'untrusted' | 'unavailable';
	expiresAt: string | null;
};

function probe(hostname: string, address: string): Promise<CertificateProbe> {
	return new Promise((resolve) => {
		const socket = connect({
			host: address,
			port: 443,
			servername: hostname,
			rejectUnauthorized: true,
		});
		const timer = setTimeout(() => finish('unavailable'), 3500);
		function finish(status: CertificateProbe['status'], expiresAt: string | null = null) {
			clearTimeout(timer);
			resolve({ address, status, expiresAt });
			socket.destroy();
		}
		socket.once('secureConnect', () => {
			const validity = socket.getPeerCertificate().valid_to;
			const expires = validity ? Date.parse(validity) : Number.NaN;
			if (!socket.authorized || !Number.isFinite(expires)) return finish('unavailable');
			const days = (expires - Date.now()) / 86_400_000;
			finish(
				days < 0 ? 'expired' : days <= 14 ? 'expiring' : 'active',
				new Date(expires).toISOString(),
			);
		});
		socket.once('error', (error: NodeJS.ErrnoException) => {
			const code = error.code ?? '';
			finish(
				code === 'CERT_HAS_EXPIRED'
					? 'expired'
					: /^(CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|ERR_TLS_CERT_ALTNAME_INVALID)/.test(
								code,
							)
						? 'untrusted'
						: 'unavailable',
			);
		});
	});
}

export async function inspectServedTls(hostname: string, matchedAddresses: string[]) {
	const addresses = [...new Set(matchedAddresses.filter(publicTlsAddress))];
	return {
		checkedAt: new Date().toISOString(),
		endpoints: await Promise.all(
			addresses.slice(0, 8).map((address) => probe(hostname, address)),
		),
		omitted: Math.max(0, addresses.length - 8),
	};
}
