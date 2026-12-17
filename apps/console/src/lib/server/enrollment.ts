import { agentEndpointReferenceSchema, serverRegistrationSchema } from '@syscraft/api-contract';
import { z } from 'zod';

const common = {
	identity: agentEndpointReferenceSchema,
	tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]{1,100}$/),
};
const local = z
	.object({
		...common,
		transport: z.literal('unix'),
		socket: z.string().startsWith('/').max(200),
	})
	.strict();
const remote = z
	.object({
		...common,
		transport: z.literal('mtls'),
		origin: z.url().refine((value) => {
			const url = new URL(value);
			return (
				url.protocol === 'https:' &&
				!url.username &&
				!url.password &&
				!url.search &&
				!url.hash &&
				url.pathname === '/'
			);
		}),
		caFile: z.string().startsWith('/'),
		certFile: z.string().startsWith('/'),
		keyFile: z.string().startsWith('/'),
	})
	.strict();
export const enrollmentSchema = z.record(
	agentEndpointReferenceSchema,
	z.discriminatedUnion('transport', [local, remote]),
);
export function enrollments(env: Record<string, string | undefined>) {
	return enrollmentSchema.parse(
		env.SYSCRAFT_AGENTS
			? JSON.parse(env.SYSCRAFT_AGENTS)
			: {
					local: {
						transport: 'unix',
						socket: env.SYSCRAFT_AGENT_SOCKET ?? '/run/syscraft/agent.sock',
						identity: env.SYSCRAFT_AGENT_ID ?? 'syscraft-local',
						tokenEnv: 'SYSCRAFT_AGENT_TOKEN',
					},
				},
	);
}
export const registrationSchema = serverRegistrationSchema;
export function validateRegistration(value: unknown, env: Record<string, string | undefined>) {
	const parsed = registrationSchema.parse(value);
	if (!Object.hasOwn(enrollments(env), parsed.endpointRef))
		throw new Error('Endpoint reference is not enrolled');
	return parsed;
}
