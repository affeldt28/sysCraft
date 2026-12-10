import '@tanstack/react-start/server-only';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { tanstackStartCookies } from 'better-auth/tanstack-start';
import { database, managedDevelopment } from './db';
import * as schema from './db/schema';
import { localDevelopmentOrigins } from './request-policy';
export function authOptions(env: Record<string, string | undefined>) {
	const origin = new URL(env.BETTER_AUTH_URL ?? 'http://127.0.0.1:3000');
	if (env.NODE_ENV === 'production' && origin.protocol !== 'https:')
		throw new Error('Authentication requires HTTPS in production');
	if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)
		throw new Error('BETTER_AUTH_SECRET must have at least 32 random characters');
	const localOrigins = managedDevelopment(env) ? localDevelopmentOrigins(origin) : [];
	return {
		appName: 'SysCraft',
		secret: env.BETTER_AUTH_SECRET,
		logger: { disabled: true },
		baseURL: origin.origin,
		trustedOrigins: localOrigins.length ? localOrigins : [origin.origin],
		emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
		user: {
			additionalFields: {
				role: {
					type: 'string' as const,
					required: false,
					defaultValue: 'admin',
					input: false,
				},
			},
		},
		session: { expiresIn: 60 * 60 * 8, updateAge: 60 * 15, cookieCache: { enabled: false } },
		rateLimit: {
			enabled: true,
			storage: 'database' as const,
			window: 60,
			max: 20,
			customRules: { '/sign-in/email': { window: 60, max: 5 } },
		},
		advanced: {
			cookiePrefix: 'syscraft',
			ipAddress: {
				ipAddressHeaders: env.SYSCRAFT_TRUST_PROXY === '1' ? ['x-forwarded-for'] : [],
			},
			disableOriginCheck: false,
			disableCSRFCheck: false,
			useSecureCookies: env.NODE_ENV === 'production',
			defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const },
		},
	};
}
let instance: ReturnType<typeof createAuth> | undefined;
export function createAuth() {
	return betterAuth({
		...authOptions(process.env),
		database: drizzleAdapter(database().db, { provider: 'pg', schema }),
		databaseHooks: {
			session: {
				create: {
					after: async (session) => {
						await database().db.insert(schema.auditEvents).values({
							id: crypto.randomUUID(),
							actor: session.userId,
							action: 'auth.sign-in',
							resourceType: 'session',
							result: 'Success',
						});
					},
				},
			},
		},
		plugins: [tanstackStartCookies()],
	});
}
export function auth() {
	return (instance ??= createAuth());
}
