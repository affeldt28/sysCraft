import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import * as m from '@/paraglide/messages';
export function DockerLogs({ serverId, id }: { serverId: string; id: string }) {
	const [following, setFollowing] = useState(false),
		[automatic, setAutomatic] = useState(true),
		[tail, setTail] = useState(100),
		[search, setSearch] = useState(''),
		[status, setStatus] = useState<'paused' | 'following' | 'reconnecting'>('paused'),
		[entries, setEntries] = useState<{ stream: string; message: string }[]>([]);
	const view = useRef<HTMLPreElement>(null);
	useEffect(() => {
		setEntries([]);
	}, [serverId, id]);
	useEffect(() => {
		if (!following) {
			setStatus('paused');
			return;
		}
		const source = new EventSource(
			`/api/docker/logs?${new URLSearchParams({ serverId, id, tail: String(tail) })}`,
		);
		source.onopen = () => setStatus('following');
		source.onerror = () => setStatus('reconnecting');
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
	const statusLabel =
		status === 'following'
			? m.docker_logs_status_following()
			: status === 'reconnecting'
				? m.docker_logs_status_reconnecting()
				: m.docker_logs_status_paused();
	return (
		<Card title={m.docker_logs_title()}>
			<p className="text-sm text-muted-foreground mb-4">{m.docker_logs_privacy_notice()}</p>
			<div className="flex flex-wrap items-end gap-3 mb-4">
				<Button onClick={() => setFollowing(!following)}>
					{following ? m.docker_logs_pause() : m.docker_logs_follow()}
				</Button>
				<label className="text-sm">
					{m.docker_logs_tail_lines()}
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
					{m.docker_logs_search()}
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
					{m.docker_logs_autoscroll()}
				</label>
				<Button variant="outline" onClick={() => setEntries([])}>
					{m.docker_logs_clear()}
				</Button>
				<span role="status" className="text-sm">
					{statusLabel}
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
				aria-label={m.docker_logs_output_aria()}
			>
				{entries
					.filter((e) => e.message.toLowerCase().includes(search.toLowerCase()))
					.map((e) => `[${e.stream}] ${e.message}`)
					.join('')}
			</pre>
		</Card>
	);
}
