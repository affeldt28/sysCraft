import { type ReactNode, useContext, useRef, useSyncExternalStore } from 'react';
import { MockService } from './service';
import { MockContext as Context } from './store-context';

export function MockProvider({
	children,
	service: supplied,
}: {
	children: ReactNode;
	service?: MockService;
}) {
	const service = useRef<MockService | null>(null);
	if (!service.current) service.current = supplied ?? new MockService();
	return <Context.Provider value={service.current}>{children}</Context.Provider>;
}
export function useMock() {
	const service = useContext(Context);
	if (!service) throw new Error('MockProvider is required.');
	const state = useSyncExternalStore(service.subscribe, service.getSnapshot, service.getSnapshot);
	return { state, service };
}
