import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useState } from 'react';
import type { DataMode } from './runtime';
export const RuntimeContext = createContext<{
	mode: DataMode;
	user: { id: string; name: string; email: string } | null;
}>({ mode: 'demo', user: null });
export function useRuntime() {
	return useContext(RuntimeContext);
}
export function RuntimeProvider({
	value,
	children,
}: {
	value: { mode: DataMode; user: { id: string; name: string; email: string } | null };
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
