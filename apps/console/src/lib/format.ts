import { m } from '@/paraglide/messages';
import { getLocale } from '@/paraglide/runtime';

export function formatBytes(
	bytes: number | null | undefined,
	options?: { unit?: 'auto' | 'KiB' | 'MiB' | 'GiB'; decimals?: number; fallback?: string },
): string {
	const fallback = options?.fallback ?? m.common_unavailable();
	if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return fallback;
	const decimals = options?.decimals ?? 1;
	const unit = options?.unit ?? 'auto';
	if (unit === 'KiB') return `${(bytes / 1024).toFixed(decimals)} KiB`;
	if (unit === 'MiB') return `${(bytes / (1024 * 1024)).toFixed(decimals)} MiB`;
	if (unit === 'GiB') return `${(bytes / (1024 * 1024 * 1024)).toFixed(decimals)} GiB`;
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(decimals)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(decimals)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(decimals)} GiB`;
}

export function formatDateTime(
	value: string | number | Date | null | undefined,
	fallback: string = m.common_never(),
): string {
	if (value == null || value === '') return fallback;
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return fallback;
	return date.toLocaleString(getLocale());
}

export function formatRelativeTime(
	value: string | number | Date | null | undefined,
	nowMs = Date.now(),
	fallback: string = m.common_never(),
): string {
	if (value == null || value === '') return fallback;
	const date = value instanceof Date ? value : new Date(value);
	const ms = date.getTime();
	if (Number.isNaN(ms)) return fallback;
	const diffSeconds = Math.round((nowMs - ms) / 1000);
	if (Math.abs(diffSeconds) < 45) return m.common_just_now();
	const diffMinutes = Math.round(diffSeconds / 60);
	if (Math.abs(diffMinutes) < 60) {
		return diffMinutes >= 0
			? m.format_minutes_ago({ count: diffMinutes })
			: m.format_in_minutes({ count: Math.abs(diffMinutes) });
	}
	const diffHours = Math.round(diffMinutes / 60);
	if (Math.abs(diffHours) < 24) {
		return diffHours >= 0
			? m.format_hours_ago({ count: diffHours })
			: m.format_in_hours({ count: Math.abs(diffHours) });
	}
	const diffDays = Math.round(diffHours / 24);
	if (Math.abs(diffDays) <= 7) {
		return diffDays >= 0
			? m.format_days_ago({ count: diffDays })
			: m.format_in_days({ count: Math.abs(diffDays) });
	}
	return date.toLocaleDateString(getLocale());
}

export function formatDuration(
	ms: number | null | undefined,
	fallback = m.common_unavailable(),
): string {
	if (ms == null || !Number.isFinite(ms) || ms < 0) return fallback;
	if (ms < 1000) return m.format_duration_ms({ value: Math.round(ms) });
	const totalSeconds = ms / 1000;
	if (totalSeconds < 60) return m.format_duration_s({ value: totalSeconds.toFixed(1) });
	const mins = Math.floor(totalSeconds / 60);
	const secs = Math.round(totalSeconds % 60);
	return secs > 0 ? m.format_duration_min_sec({ mins, secs }) : m.format_duration_min({ mins });
}

export function formatNumber(
	value: number | null | undefined,
	fallback = m.common_unavailable(),
): string {
	if (value == null || !Number.isFinite(value)) return fallback;
	return value.toLocaleString(getLocale());
}
