import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
export function DockerLogs({ serverId, id }: { serverId: string; id: string }) {
	const [following, setFollowing] = useState(false),
		[automatic, setAutomatic] = useState(true),
		[tail, setTail] = useState(100),
		[search, setSearch] = useState(''),
		[status, setStatus] = useState('Paused'),
		[entries, setEntries] = useState<{ stream: string; message: string }[]>([]);
	const view = useRef<HTMLPreElement>(null);
	useEffect(() => {
		setEntries([]);
	}, [serverId, id]);
	useEffect(() => {
		if (!following) {
			setStatus('Paused');
			return;
		}
		const source = new EventSource(
			`/api/docker/logs?${new URLSearchParams({ serverId, id, tail: String(tail) })}`,
		);
		source.onopen = () => setStatus('Following');
		source.onerror = () => setStatus('Reconnecting…');
		source.onmessage = (event) => {
			try {
				const value = JSON.parse(event.data) as { stream: string; message: string };
				if (
					!['stdout', 'stderr', 'console'].includes(value.stream) ||
					typeof value.message !== 'string'
				)
					return;
				setEntries((previous) => {
					const item = { stream: value.stream, message: value.message.slice(0, 16384) };
					if (
						previous
							.slice(-500)
							.some((v) => v.stream === item.stream && v.message === item.message)
					)
						return previous;
					const next = [...previous, item].slice(-1000);
					let bytes = 0;
					return next
						.reverse()
						.filter((v) => {
							bytes += new TextEncoder().encode(v.message).byteLength;
							return bytes <= 65536;
						})
						.reverse();
				});
			} catch {
				/* Malformed events are not displayed. */
			}
		};
		return () => source.close();
	}, [following, serverId, id, tail]);
	useEffect(() => {
		if (automatic && view.current) view.current.scrollTop = view.current.scrollHeight;
	}, [entries, automatic]);
	return (
		<Card title="Live container logs">
			<p className="text-sm text-muted-foreground mb-4">
				Logs may contain secrets. SysCraft keeps at most 1,000 entries / 64 KiB in this view
				and does not store their contents. Reconnection retrieves the requested tail.
			</p>
			<div className="flex flex-wrap items-end gap-3 mb-4">
				<Button onClick={() => setFollowing(!following)}>
					{following ? 'Pause' : 'Follow logs'}
				</Button>
				<label className="text-sm">
					Tail lines
					<Input
						className="block"
						type="number"
						min="1"
						max="500"
						value={tail}
						onChange={(e) =>
							setTail(Math.min(500, Math.max(1, Number(e.target.value))))
						}
					/>
				</label>
				<label className="text-sm">
					Search
					<Input
						className="block"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
				</label>
				<label>
					<Input
						type="checkbox"
						checked={automatic}
						onChange={(e) => setAutomatic(e.target.checked)}
					/>{' '}
					Auto-scroll
				</label>
				<Button variant="outline" onClick={() => setEntries([])}>
					Clear
				</Button>
				<span role="status" className="text-sm">
					{status}
				</span>
			</div>
			<pre
				ref={view}
				onScroll={() => {
					if (
						view.current &&
						view.current.scrollHeight -
							view.current.scrollTop -
							view.current.clientHeight >
							40
					)
						setAutomatic(false);
				}}
				className="terminal whitespace-pre-wrap break-all max-h-96 overflow-auto"
				aria-label="Container log output"
			>
				{entries
					.filter((e) => e.message.toLowerCase().includes(search.toLowerCase()))
					.map((e) => `[${e.stream}] ${e.message}`)
					.join('')}
			</pre>
		</Card>
	);
}
