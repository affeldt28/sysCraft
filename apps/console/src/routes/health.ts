import { SYSCRAFT_CHANNEL, SYSCRAFT_COMPATIBILITY, SYSCRAFT_VERSION } from '@syscraft/api-contract';
import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/health')({
	server: {
		handlers: {
			GET: () =>
				Response.json(
					{
						status: 'healthy',
						service: 'syscraft-web',
						version: SYSCRAFT_VERSION,
						channel: SYSCRAFT_CHANNEL,
						protocolVersion: SYSCRAFT_COMPATIBILITY.protocolVersion,
					},
					{ headers: { 'cache-control': 'no-store' } },
				),
		},
	},
});
