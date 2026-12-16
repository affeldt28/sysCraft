import type { Permission } from '@syscraft/api-contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useState } from 'react';

export interface RuntimeUser {
	id: string;
	name: string;
	email: string;
	role?: string;
	roleName?: string;
	isAdmin?: boolean;
	permissions?: Permission[];
	hasAnyProjectAccess?: boolean;
	hasAnyWebsiteAccess?: boolean;
}

export const RuntimeContext = createContext<{
	user: RuntimeUser | null;
}>({ user: null });
export function useRuntime() {
	return useContext(RuntimeContext);
}
export function RuntimeProvider({
	value,
	children,
}: {
	value: { user: RuntimeUser | null };
	children: ReactNode;
}) {
	const [client] = useState(
		() =>
			new QueryClient({
				defaultOptions: {
					queries: {
						staleTime: 15000,
						gcTime: 60000,
						retry: 1,
						refetchOnWindowFocus: true,
						refetchIntervalInBackground: false,
					},
				},
			}),
	);
	return (
		<RuntimeContext.Provider value={value}>
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		</RuntimeContext.Provider>
	);
}
