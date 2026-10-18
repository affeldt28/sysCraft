// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DockerLogs } from './docker-logs';

vi.mock('@/components/shared/ui', () => ({
	Card: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));
class Source {
	static current: Source;
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	close = vi.fn();
	constructor(public url: string) {
		Source.current = this;
	}
}
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});
it('streams only when requested, filters output, reconnects and closes on pause', async () => {
	vi.stubGlobal('EventSource', Source);
	render(<DockerLogs serverId="server" id="container" />);
	expect(screen.getByText('Paused')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Follow logs' }));
	await waitFor(() => expect(Source.current).toBeDefined());
	expect(Source.current.url).toContain('/api/docker/logs?');
	Source.current.onopen?.();
	Source.current.onmessage?.({
		data: JSON.stringify({ stream: 'stderr', message: 'unique failure' }),
	});
	await screen.findByText('[stderr] unique failure');
	fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'different' } });
	expect(screen.queryByText('[stderr] unique failure')).toBeNull();
	Source.current.onerror?.();
	await screen.findByText('Reconnecting…');
	fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
	expect(Source.current.close).toHaveBeenCalled();
});
