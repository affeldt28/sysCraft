import type { Permission } from '@syscraft/api-contract';

export type ActionScope =
	| { type: 'project'; projectId: string }
	| { type: 'website'; websiteId: string };

export async function runAdminAction<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).run(operation, fn);
}

export async function runAuthAction<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return (await import('./server/action')).runAuthenticated(operation, (actor, requestId) =>
		fn(actor, requestId),
	);
}

export async function runPermittedAction<T>(
	operation: string,
	permission: Permission,
	fn: (actor: string, requestId: string) => Promise<T>,
	scope?: ActionScope,
) {
	return runAuthAction(operation, async (actor, requestId) => {
		const { requirePermission } = await import('./server/rbac');
		await requirePermission(actor, permission, scope);
		return fn(actor, requestId);
	});
}

export async function runAnyPermittedAction<T>(
	operation: string,
	permissions: readonly Permission[],
	fn: (actor: string, requestId: string) => Promise<T>,
	scope?: ActionScope,
) {
	return runAuthAction(operation, async (actor, requestId) => {
		const { requireAnyPermission } = await import('./server/rbac');
		await requireAnyPermission(actor, permissions, scope);
		return fn(actor, requestId);
	});
}
