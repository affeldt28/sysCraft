export function formatBytes(
	bytes: number | null | undefined,
	options?: { unit?: 'auto' | 'KiB' | 'MiB' | 'GiB'; decimals?: number; fallback?: string },
): string {
	const fallback = options?.fallback ?? 'Unavailable';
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
	fallback = 'Never',
): string {
	if (value == null || value === '') return fallback;
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return fallback;
	return date.toLocaleString();
}

export function formatRelativeTime(
	value: string | number | Date | null | undefined,
	nowMs = Date.now(),
	fallback = 'Never',
): string {
	if (value == null || value === '') return fallback;
	const date = value instanceof Date ? value : new Date(value);
	const ms = date.getTime();
	if (Number.isNaN(ms)) return fallback;
	const diffSeconds = Math.round((nowMs - ms) / 1000);
	if (Math.abs(diffSeconds) < 45) return 'Just now';
	const diffMinutes = Math.round(diffSeconds / 60);
	if (Math.abs(diffMinutes) < 60) {
		return diffMinutes >= 0 ? `${diffMinutes}m ago` : `in ${Math.abs(diffMinutes)}m`;
	}
	const diffHours = Math.round(diffMinutes / 60);
	if (Math.abs(diffHours) < 24) {
		return diffHours >= 0 ? `${diffHours}h ago` : `in ${Math.abs(diffHours)}h`;
	}
	const diffDays = Math.round(diffHours / 24);
	if (Math.abs(diffDays) <= 7) {
		return diffDays >= 0 ? `${diffDays}d ago` : `in ${Math.abs(diffDays)}d`;
	}
	return date.toLocaleDateString();
}

export function formatDuration(ms: number | null | undefined, fallback = 'Unavailable'): string {
	if (ms == null || !Number.isFinite(ms) || ms < 0) return fallback;
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const totalSeconds = ms / 1000;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)} s`;
	const mins = Math.floor(totalSeconds / 60);
	const secs = Math.round(totalSeconds % 60);
	return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatNumber(value: number | null | undefined, fallback = 'Unavailable'): string {
	if (value == null || !Number.isFinite(value)) return fallback;
	return value.toLocaleString();
}
