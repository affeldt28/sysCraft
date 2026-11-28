import { useState } from 'react';
import {
	Area,
	AreaChart,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from 'recharts';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Card } from './ui';

const series: Record<string, number[]> = {
	'1h': [14, 18, 16, 24, 32, 22, 20, 28, 38, 29, 32, 26],
	'24h': [20, 16, 12, 10, 14, 25, 42, 35, 48, 38, 31, 32],
	'7d': [24, 29, 20, 38, 31, 27, 34, 29, 40, 30, 26, 32],
};
export function MetricsChart({
	title = 'Resource utilization',
	mode = 'resources',
	offset = 0,
}: {
	title?: string;
	mode?: 'resources' | 'network' | 'security';
	offset?: number;
}) {
	const [range, setRange] = useState('24h');
	const data = (series[range] ?? []).map((value, i) => ({
		time: range === '7d' ? `Day ${i + 1}` : range === '1h' ? `${i * 5}m` : `${i * 2}:00`,
		cpu: value + offset,
		memory: Math.min(95, value * 0.5 + 24 + offset),
		disk: 45 + i * 0.5,
		traffic: value * 2,
		events: Math.round(value * 0.3),
	}));
	const lines: [string, string][] =
		mode === 'network'
			? [['traffic', 'Traffic (Mbps)']]
			: mode === 'security'
				? [['events', 'Security events']]
				: [
						['cpu', 'CPU %'],
						['memory', 'Memory %'],
						['disk', 'Disk %'],
					];
	return (
		<Card>
			<div className="flex items-center justify-between gap-3 mb-6">
				<h2>{title}</h2>
				<SearchableSelect
					aria-label={`Time range for ${title}`}
					value={range}
					onChange={(e) => setRange(e.target.value)}
				>
					<option value="1h">Last hour</option>
					<option value="24h">Last 24 hours</option>
					<option value="7d">Last 7 days</option>
				</SearchableSelect>
			</div>
			<div
				className="h-52 w-full min-w-0"
				role="img"
				aria-label={`${title}: ${range} resource measurements. ${lines.map((line) => line[1]).join(', ')}.`}
			>
				<ResponsiveContainer width="100%" height="100%" minWidth={0}>
					<AreaChart data={data} margin={{ top: 5, right: 10, left: -26, bottom: 0 }}>
						<CartesianGrid
							vertical={false}
							stroke="var(--border)"
							strokeDasharray="3 4"
						/>
						<XAxis
							dataKey="time"
							tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
							axisLine={false}
							tickLine={false}
							minTickGap={22}
						/>
						<YAxis
							tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
							axisLine={false}
							tickLine={false}
						/>
						<Tooltip
							itemStyle={{ color: 'var(--foreground)' }}
							labelStyle={{ color: 'var(--foreground)' }}
							contentStyle={{
								background: 'var(--card)',
								border: '1px solid var(--border)',
								borderRadius: 'var(--radius)',
								fontSize: 12,
							}}
						/>
						{lines.map((line, i) => (
							<Area
								key={line[0]}
								dataKey={line[0]}
								name={line[1]}
								type="monotone"
								stroke={['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)'][i]}
								fill={['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)'][i]}
								fillOpacity={i === 0 ? 0.07 : 0}
								strokeWidth={1.8}
								strokeDasharray={['0', '6 3', '2 3'][i]}
								isAnimationActive={false}
							/>
						))}
					</AreaChart>
				</ResponsiveContainer>
			</div>
			<div className="flex gap-5 mt-4 text-xs text-muted-foreground">
				{lines.map((line, i) => (
					<span key={line[0]} className="inline-flex items-center gap-2">
						<span
							className="size-2 rounded-full"
							style={{
								background: ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)'][
									i
								],
							}}
						/>
						{line[1]}
					</span>
				))}
			</div>
		</Card>
	);
}
