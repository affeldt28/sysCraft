import { Link } from '@tanstack/react-router';
import { AlertDialog, ContextMenu } from 'radix-ui';
import {
	type ComponentProps,
	createContext,
	type FormEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from 'react';
import { Badge as StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	CardContent,
	CardDescription,
	CardHeader,
	Card as CardRoot,
	CardTitle,
} from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldError, FieldGroup } from '@/components/ui/field';
import {
	Bell,
	Check,
	ChevronDown,
	Inbox,
	LoaderCircle,
	MoreHorizontal,
	Search,
	ShieldAlert,
	X,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupInput } from '@/components/ui/input-group';
import { NativeSelect } from '@/components/ui/native-select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { m } from '@/paraglide/messages';
import { type Confirmation, Feedback, type FeedbackTone } from './feedback-context';

export function NavLink({
	href,
	children,
	...props
}: Omit<ComponentProps<typeof Link>, 'to'> & {
	href: string;
}) {
	return (
		<Link to={href as '/'} {...props}>
			{children}
		</Link>
	);
}
export function PageHeader({
	title,
	description,
	children,
}: {
	title: string;
	description?: string;
	children?: ReactNode;
}) {
	return (
		<div className="mb-5 flex flex-col items-start justify-between gap-4.5 md:mb-6 md:flex-row md:items-center md:max-[68.8125rem]:flex-wrap max-md:[&>div]:min-w-0 max-md:[&>div]:max-w-full max-md:[&_h1]:wrap-anywhere max-md:[&_h1]:text-[1.45rem]">
			<div>
				<h1>{title}</h1>
				{description && <p className="text-muted-foreground mt-2 text-sm">{description}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-2">{children}</div>
		</div>
	);
}
export function Card({
	title,
	description,
	children,
	className,
}: {
	title?: string;
	description?: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<CardRoot className={className}>
			{title && (
				<CardHeader>
					<CardTitle>{title}</CardTitle>
					{description && <CardDescription>{description}</CardDescription>}
				</CardHeader>
			)}
			<CardContent>{children}</CardContent>
		</CardRoot>
	);
}
export type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
	success: 'bg-success-surface text-success',
	danger: 'bg-danger-surface text-destructive',
	info: 'bg-info-surface text-info',
	warning: 'bg-warning-surface text-warning',
	neutral: 'bg-muted text-muted-foreground',
};

const BADGE_STATUS_TONES: Record<string, BadgeTone> = {
	running: 'success',
	connected: 'success',
	completed: 'success',
	succeeded: 'success',
	healthy: 'success',
	success: 'success',
	enabled: 'success',
	active: 'success',
	online: 'success',
	ready: 'success',
	available: 'success',
	configured: 'success',
	protected: 'info',
	read: 'success',
	verified: 'success',
	managed: 'success',
	queued: 'info',
	pending: 'info',
	created: 'info',
	paused: 'info',
	'read only': 'info',
	system: 'info',
	skipped: 'info',
	cancelled: 'warning',
	canceled: 'warning',
	failed: 'danger',
	error: 'danger',
	unhealthy: 'danger',
	denied: 'danger',
	blocked: 'danger',
	offline: 'danger',
	revoked: 'danger',
	critical: 'danger',
	deleted: 'danger',
	installing: 'warning',
	removing: 'warning',
	deploying: 'warning',
	creating: 'warning',
	restoring: 'warning',
	unavailable: 'warning',
	unread: 'warning',
	degraded: 'warning',
	warning: 'warning',
	stale: 'warning',
	waiting: 'warning',
	interrupted: 'warning',
	suspended: 'warning',
	provisioning: 'info',
	missing: 'danger',
};

const BADGE_STATUS_LABELS: Record<string, () => string> = {
	running: () => m.status_running(),
	connected: () => m.status_connected(),
	completed: () => m.status_completed(),
	succeeded: () => m.status_succeeded(),
	healthy: () => m.status_healthy(),
	success: () => m.status_success(),
	enabled: () => m.status_enabled(),
	active: () => m.status_active(),
	online: () => m.status_online(),
	ready: () => m.status_ready(),
	available: () => m.status_available(),
	read: () => m.status_read(),
	verified: () => m.status_verified(),
	queued: () => m.status_queued(),
	pending: () => m.status_pending(),
	'read only': () => m.status_read_only(),
	system: () => m.status_system(),
	skipped: () => m.status_skipped(),
	failed: () => m.status_failed(),
	error: () => m.status_error(),
	unhealthy: () => m.status_unhealthy(),
	denied: () => m.status_denied(),
	blocked: () => m.status_blocked(),
	offline: () => m.status_offline(),
	revoked: () => m.status_revoked(),
	critical: () => m.status_critical(),
	deleted: () => m.status_deleted(),
	installing: () => m.status_installing(),
	removing: () => m.status_removing(),
	deploying: () => m.status_deploying(),
	creating: () => m.status_creating(),
	restoring: () => m.status_restoring(),
	unavailable: () => m.status_unavailable(),
	unread: () => m.status_unread(),
	degraded: () => m.status_degraded(),
	warning: () => m.status_warning(),
	stale: () => m.status_stale(),
	waiting: () => m.status_waiting(),
	stopped: () => m.status_stopped(),
	unknown: () => m.status_unknown(),
	disabled: () => m.status_disabled(),
	administrator: () => m.common_administrator(),
	admin: () => m.status_admin(),
	webmaster: () => m.status_webmaster(),
	viewer: () => m.status_viewer(),
	custom: () => m.status_custom(),
	none: () => m.status_none(),
	managed: () => m.status_managed(),
	cancelled: () => m.status_cancelled(),
	canceled: () => m.status_canceled(),
	paused: () => m.status_paused(),
	exited: () => m.status_exited(),
	created: () => m.status_created(),
	inactive: () => m.status_inactive(),
	suspended: () => m.status_suspended(),
	provisioning: () => m.status_provisioning(),
	missing: () => m.status_missing(),
	interrupted: () => m.status_interrupted(),
	not_installed: () => m.status_not_installed(),
	unchanged: () => m.status_unchanged(),
	protected: () => m.status_protected(),
	configured: () => m.status_configured(),
};

export function translateStatus(status: string): string {
	return BADGE_STATUS_LABELS[status.toLowerCase()]?.() ?? status;
}

export function Badge({ status, tone }: { status: string; tone?: BadgeTone }) {
	const resolvedTone = tone ?? BADGE_STATUS_TONES[status.toLowerCase()] ?? 'neutral';
	return (
		<StatusBadge className={BADGE_TONE_CLASSES[resolvedTone]}>
			<span
				aria-hidden="true"
				className="inline-block size-1.25 shrink-0 rounded-full bg-current"
			/>
			{translateStatus(status)}
		</StatusBadge>
	);
}
export function Usage({ value, label }: { value: number; label?: string }) {
	return (
		<div className="min-w-21.25 max-w-45">
			<div className="flex justify-between gap-4 text-xs">
				<span>{label}</span>
				<span className="tabular-nums">{value}%</span>
			</div>
			<div className="mt-1.5 h-0.75 overflow-hidden rounded-sm bg-muted [&>div]:h-full [&>div]:rounded-sm [&>div]:bg-chart-1">
				<div style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
			</div>
		</div>
	);
}
export function Metric({
	label,
	value,
	detail,
	icon,
}: {
	label: string;
	value: string | number;
	detail?: string;
	icon?: ReactNode;
}) {
	return (
		<div className="min-w-0 rounded-lg border bg-card px-5 py-4.5">
			<div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
				<span>{label}</span>
				{icon}
			</div>
			<p className="text-3xl font-semibold tracking-tight mt-4 tabular-nums">{value}</p>
			{detail && <p className="mt-2 text-xs text-muted-foreground">{detail}</p>}
		</div>
	);
}
export function Empty({
	title,
	description,
	children,
}: {
	title?: string;
	description?: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-muted-foreground [&>h3]:text-base [&>h3]:font-semibold [&>h3]:text-foreground [&>p]:max-w-[52ch] [&>p]:text-[13px]">
			<Inbox size={26} aria-hidden="true" />
			<h3>{title ?? m.empty_title()}</h3>
			<p>{description ?? m.empty_description()}</p>
			{children}
		</div>
	);
}
export function Tabs({
	items,
	active,
	label,
}: {
	items: { label: string; href: string }[];
	active: string;
	label?: string;
}) {
	return (
		<nav
			aria-label={label ?? m.ui_page_sections()}
			className="mt-1 mb-6 flex gap-5 overflow-x-auto border-b whitespace-nowrap md:gap-6"
		>
			{items.map((item) => (
				<Link
					key={item.href}
					to={item.href as '/'}
					activeOptions={{ exact: true, includeSearch: false }}
					activeProps={{ className: '' }}
					aria-current={active === item.href ? 'page' : undefined}
					className={cn(
						'min-h-11 border-b-2 py-3 text-sm',
						active === item.href
							? 'border-accent-text font-medium text-accent-text'
							: 'border-transparent text-muted-foreground',
					)}
				>
					{item.label}
				</Link>
			))}
		</nav>
	);
}

export const INPUT_CLASS = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

export function FormField({
	label,
	hint,
	error,
	htmlFor,
	required,
	className,
	children,
}: {
	label: ReactNode;
	hint?: ReactNode;
	error?: ReactNode;
	htmlFor?: string;
	required?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const labelContent = (
		<span className="text-xs font-medium text-foreground">
			{label}
			{required && <span aria-hidden="true"> *</span>}
		</span>
	);
	if (htmlFor) {
		return (
			<FieldGroup className={className}>
				<label htmlFor={htmlFor} className="text-xs font-medium text-foreground">
					{label}
					{required && <span aria-hidden="true"> *</span>}
				</label>
				{children}
				{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
				{error && <FieldError>{error}</FieldError>}
			</FieldGroup>
		);
	}
	return (
		<FieldGroup className={className}>
			<label className="flex flex-col gap-1.5 text-sm">
				{labelContent}
				{children}
			</label>
			{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
			{error && <FieldError>{error}</FieldError>}
		</FieldGroup>
	);
}

export function LoadingState({ message, className }: { message?: string; className?: string }) {
	return (
		<div
			role="status"
			className={cn(
				'flex items-center gap-2 rounded-md border bg-card px-4 py-3 text-sm text-muted-foreground',
				className,
			)}
		>
			<LoaderCircle size={16} className="animate-spin shrink-0" aria-hidden="true" />
			<span>{message ?? m.common_loading_ellipsis()}</span>
		</div>
	);
}

export function ErrorState({
	error,
	fallback,
	onRetry,
	className,
}: {
	error: unknown;
	fallback?: string;
	onRetry?: () => void;
	className?: string;
}) {
	const resolvedFallback = fallback ?? m.ui_unable_to_load();
	const message =
		typeof error === 'string'
			? error
			: error instanceof Error
				? error.message
				: resolvedFallback;
	return (
		<div
			role="alert"
			className={cn(
				'flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/25 bg-danger-surface px-3.5 py-2.5 text-sm text-destructive',
				className,
			)}
		>
			<div className="flex items-center gap-2">
				<ShieldAlert size={16} className="shrink-0" aria-hidden="true" />
				<span>{message}</span>
			</div>
			{onRetry && (
				<Button type="button" size="default" variant="outline" onClick={onRetry}>
					{m.common_retry()}
				</Button>
			)}
		</div>
	);
}

export function CopyButton({
	value,
	label,
	copiedLabel,
	text,
	variant = 'outline',
	size = 'default',
	className,
	onCopied,
}: {
	value: string;
	label?: string;
	copiedLabel?: string;
	text?: string;
	variant?: 'outline' | 'ghost' | 'default';
	size?: 'default' | 'icon';
	className?: string;
	onCopied?: (copied: boolean) => void;
}) {
	const [copiedValue, setCopiedValue] = useState<string | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		},
		[],
	);
	const copied = copiedValue === value;
	const resolvedLabel = label ?? m.common_copy();
	const resolvedCopiedLabel = copiedLabel ?? m.ui_label_copied({ label: resolvedLabel });
	return (
		<Button
			type="button"
			variant={variant}
			size={size}
			className={className}
			aria-label={copied ? resolvedCopiedLabel : resolvedLabel}
			title={copied ? resolvedCopiedLabel : resolvedLabel}
			onClick={async () => {
				if (timerRef.current) clearTimeout(timerRef.current);
				try {
					await navigator.clipboard?.writeText(value);
					setCopiedValue(value);
					onCopied?.(true);
					timerRef.current = setTimeout(() => setCopiedValue(null), 2000);
				} catch {
					setCopiedValue(null);
					onCopied?.(false);
				}
			}}
		>
			{copied ? (
				<Check size={15} className="shrink-0 text-success" aria-hidden="true" />
			) : (
				<svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" aria-hidden="true">
					<rect
						x="9"
						y="9"
						width="11"
						height="11"
						rx="2"
						stroke="currentColor"
						strokeWidth="1.75"
					/>
					<path
						d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"
						stroke="currentColor"
						strokeWidth="1.75"
						strokeLinecap="round"
					/>
				</svg>
			)}
			{text && <span>{copied ? m.common_copied() : text}</span>}
		</Button>
	);
}
export type Option = string | { value: string; label: string };
export interface FieldSpec {
	name: string;
	label: string;
	type?: string;
	options?: Option[];
	hint?: string;
	required?: boolean;
	min?: number;
	max?: number;
	placeholder?: string;
	disabled?: boolean;
}
export function Field({
	label,
	value,
	onChange,
	options,
	type = 'text',
	hint,
	...props
}: FieldSpec & { value: string; onChange: (value: string) => void }) {
	const id = useId();
	const { name, required, min, max, placeholder, disabled } = props;
	return (
		<FieldGroup>
			<label htmlFor={id}>
				{label}
				{required && <span aria-hidden="true"> *</span>}
			</label>
			{options ? (
				<SearchableSelect
					id={id}
					name={name}
					value={value}
					required={required}
					disabled={disabled}
					onChange={(e) => onChange(e.target.value)}
				>
					{options.map((option) => {
						const item =
							typeof option === 'string' ? { value: option, label: option } : option;
						return (
							<option key={item.value} value={item.value}>
								{item.label}
							</option>
						);
					})}
				</SearchableSelect>
			) : type === 'textarea' ? (
				<Textarea
					id={id}
					name={name}
					value={value}
					required={required}
					placeholder={placeholder}
					disabled={disabled}
					rows={4}
					onChange={(e) => onChange(e.target.value)}
					className="font-mono text-xs"
				/>
			) : (
				<Input
					id={id}
					name={name}
					type={type}
					step={type === 'number' ? 'any' : undefined}
					value={value}
					min={min}
					max={max}
					placeholder={placeholder}
					required={required}
					disabled={disabled}
					autoComplete="off"
					onChange={(e) => onChange(e.target.value)}
				/>
			)}
			{hint && <p>{hint}</p>}
		</FieldGroup>
	);
}
export function FieldsForm({
	title,
	description,
	fields,
	initial,
	onSave,
	submit,
	successMessage,
	children,
	normalizeValues,
}: {
	title?: string;
	description?: string;
	fields: FieldSpec[] | ((values: Record<string, string>) => FieldSpec[]);
	normalizeValues?: (values: Record<string, string>, field: string) => Record<string, string>;
	initial: Record<string, string>;
	onSave: (values: Record<string, string>) => Promise<void> | void;
	submit?: string;
	successMessage?: string;
	children?: ReactNode;
}) {
	const [values, setValues] = useState(initial);
	const [dirty, setDirty] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [saved, setSaved] = useState(false);
	const initialKey = JSON.stringify(initial);
	const prevInitialKey = useRef(initialKey);
	useEffect(() => {
		if (prevInitialKey.current !== initialKey) {
			prevInitialKey.current = initialKey;
			if (!dirty) {
				setValues(initial);
			}
		}
	}, [initial, initialKey, dirty]);
	async function save(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError('');
		setSaved(false);
		try {
			await onSave(values);
			setDirty(false);
			setSaved(true);
		} catch (error) {
			setError(error instanceof Error ? error.message : m.ui_unable_to_save());
		} finally {
			setBusy(false);
		}
	}
	return (
		<form onSubmit={save} className="space-y-5">
			{title && (
				<div>
					<h2 className="font-semibold">{title}</h2>
					{description && (
						<p className="text-sm text-muted-foreground mt-1">{description}</p>
					)}
				</div>
			)}
			<div className="grid gap-5 md:grid-cols-2">
				{(typeof fields === 'function' ? fields(values) : fields).map((field) => (
					<Field
						key={field.name}
						{...field}
						value={values[field.name] ?? ''}
						onChange={(value) => {
							const next = { ...values, [field.name]: value };
							setValues(normalizeValues ? normalizeValues(next, field.name) : next);
							setDirty(true);
							setSaved(false);
						}}
					/>
				))}
			</div>
			{children}
			{error && <FieldError>{error}</FieldError>}
			<div className="flex flex-wrap items-center gap-3">
				<Button type="submit" disabled={busy}>
					{busy && <LoaderCircle size={14} className="animate-spin" />}
					{busy ? m.common_saving() : (submit ?? m.common_save_changes())}
				</Button>
				{dirty && (
					<Button
						type="button"
						variant="outline"
						disabled={busy}
						onClick={() => {
							setValues(initial);
							setDirty(false);
							setError('');
							setSaved(false);
						}}
					>
						{m.common_reset()}
					</Button>
				)}
				{saved && (
					<p role="status" className="text-sm text-success">
						{successMessage ?? m.ui_settings_saved()}
					</p>
				)}
			</div>
		</form>
	);
}
export function Modal({
	open,
	onOpenChange,
	onCloseAutoFocus,
	title,
	description,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent onCloseAutoFocus={onCloseAutoFocus}>
				<DialogTitle className="pr-8 text-lg font-semibold">{title}</DialogTitle>
				<DialogDescription className="mt-2 mb-6 text-sm text-muted-foreground">
					{description ?? m.ui_modal_default_description()}
				</DialogDescription>
				{children}
			</DialogContent>
		</Dialog>
	);
}
export interface Action {
	label: string;
	onClick: () => void;
	danger?: boolean;
	disabled?: boolean;
}
export function Actions({
	items,
	label,
	trigger,
	header,
}: {
	items: Action[];
	label?: string;
	trigger?: ReactNode;
	header?: ReactNode;
}) {
	return (
		<DropdownMenu modal={false}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size={trigger ? 'default' : 'icon'}
					aria-label={label ?? m.ui_resource_actions()}
				>
					{trigger ?? <MoreHorizontal size={16} />}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{header && (
					<>
						<DropdownMenuLabel>{header}</DropdownMenuLabel>
						<DropdownMenuSeparator />
					</>
				)}
				{items.map((item) => (
					<DropdownMenuItem
						key={item.label}
						className={
							item.danger
								? 'text-destructive data-highlighted:bg-danger-surface data-highlighted:text-destructive'
								: undefined
						}
						disabled={item.disabled}
						onSelect={item.onClick}
					>
						{item.label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
interface ToastEntry {
	id: number;
	message: string;
	tone: FeedbackTone;
}

const TOAST_AUTO_DISMISS_MS = 5000;

export function FeedbackProvider({ children }: { children: ReactNode }) {
	const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
	const [toasts, setToasts] = useState<ToastEntry[]>([]);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const nextToastId = useRef(0);
	const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

	const dismissToast = useCallback((id: number) => {
		const timer = timers.current.get(id);
		if (timer) {
			clearTimeout(timer);
			timers.current.delete(id);
		}
		setToasts((prev) => prev.filter((item) => item.id !== id));
	}, []);

	const notify = useCallback((message: string, tone: FeedbackTone = 'success') => {
		if (!message) return;
		const id = ++nextToastId.current;
		setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
		if (tone !== 'error') {
			const timer = setTimeout(() => {
				timers.current.delete(id);
				setToasts((prev) => prev.filter((item) => item.id !== id));
			}, TOAST_AUTO_DISMISS_MS);
			timers.current.set(id, timer);
		}
	}, []);

	const notifyError = useCallback((message: string) => notify(message, 'error'), [notify]);

	useEffect(() => {
		return () => {
			for (const timer of timers.current.values()) clearTimeout(timer);
			timers.current.clear();
		};
	}, []);

	async function run(action: () => void | Promise<unknown>, message?: string) {
		setBusy(true);
		try {
			await action();
			notify(message ?? m.ui_action_completed(), 'success');
			return true;
		} catch (error) {
			notify(error instanceof Error ? error.message : m.ui_action_failed_retry(), 'error');
			return false;
		} finally {
			setBusy(false);
		}
	}
	async function accept() {
		if (!confirmation) return;
		setBusy(true);
		setError('');
		try {
			await confirmation.action();
			setConfirmation(null);
			notify(m.ui_action_completed(), 'success');
		} catch (error) {
			setError(error instanceof Error ? error.message : m.ui_action_failed());
		} finally {
			setBusy(false);
		}
	}
	return (
		<Feedback.Provider
			value={{
				confirm: (value) => {
					setError('');
					setConfirmation(value);
				},
				run,
				notify,
				notifyError,
				busy,
			}}
		>
			{children}
			<AlertDialog.Root
				open={!!confirmation}
				onOpenChange={(open) => {
					if (!open && !busy) setConfirmation(null);
				}}
			>
				<AlertDialog.Portal>
					<AlertDialog.Overlay className="fixed inset-0 z-80 bg-overlay" />
					<AlertDialog.Content className="fixed top-1/2 left-1/2 z-81 max-h-[90dvh] w-[min(580px,calc(100vw-28px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-card p-5.5 text-foreground shadow-dialog md:p-6.5 max-w-md">
						<AlertDialog.Title className="text-lg font-semibold">
							{confirmation?.title}
						</AlertDialog.Title>
						<AlertDialog.Description className="my-4 text-sm text-muted-foreground">
							{confirmation?.message}
						</AlertDialog.Description>
						{error && <FieldError className="mb-4">{error}</FieldError>}
						<div className="flex justify-end gap-2">
							<AlertDialog.Cancel asChild>
								<Button variant="outline" disabled={busy}>
									{m.common_cancel()}
								</Button>
							</AlertDialog.Cancel>
							<Button
								onClick={accept}
								disabled={busy}
								className="bg-destructive-fill text-primary-foreground"
							>
								{busy
									? m.common_working()
									: (confirmation?.label ?? m.common_confirm())}
							</Button>
						</div>
					</AlertDialog.Content>
				</AlertDialog.Portal>
			</AlertDialog.Root>
			{toasts.length > 0 && (
				<div className="fixed right-4 bottom-4 z-100 flex max-w-[min(460px,calc(100vw-32px))] flex-col gap-2 md:right-6 md:bottom-6">
					{toasts.map((item) => {
						const isError = item.tone === 'error';
						const isInfo = item.tone === 'info';
						return (
							<div
								key={item.id}
								role={isError ? 'alert' : 'status'}
								className={cn(
									'flex items-center gap-2.5 rounded-md border px-4 py-3.5 text-xs shadow-soft [&>button]:ml-auto',
									isError
										? 'border-destructive/30 bg-danger-surface text-destructive'
										: isInfo
											? 'border-info/30 bg-info-surface text-info'
											: 'bg-card text-foreground',
								)}
							>
								{isError ? (
									<ShieldAlert
										size={17}
										className="shrink-0"
										aria-hidden="true"
									/>
								) : isInfo ? (
									<Bell size={17} className="shrink-0" aria-hidden="true" />
								) : (
									<Check
										size={17}
										className="shrink-0 text-success"
										aria-hidden="true"
									/>
								)}
								<span>{item.message}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									className="size-7 text-muted-foreground hover:text-foreground"
									onClick={() => dismissToast(item.id)}
									aria-label={m.ui_dismiss_notification()}
								>
									<X size={16} />
								</Button>
							</div>
						);
					})}
				</div>
			)}
		</Feedback.Provider>
	);
}
export function useFeedback() {
	const context = useContext(Feedback);
	if (!context) throw new Error('FeedbackProvider is required');
	return {
		...context,
		notifyError: context.notifyError ?? ((message: string) => context.notify(message, 'error')),
	};
}
export interface Column<T> {
	key: string;
	label: string;
	value: (row: T) => string | number;
	render?: (row: T) => ReactNode;
}
export function filterRows<T>(rows: T[], columns: Column<T>[], query: string) {
	const normalized = query.trim().toLowerCase();
	return rows.filter((row) =>
		columns.some((col) => String(col.value(row)).toLowerCase().includes(normalized)),
	);
}
export function DataTable<T extends { id: string }>({
	rows,
	columns,
	actions,
	bulk,
	filter,
	searchLabel,
	empty,
	initialSort,
}: {
	rows: T[];
	columns: Column<T>[];
	actions?: (row: T) => Action[];
	bulk?: (ids: string[]) => ReactNode;
	filter?: ReactNode;
	searchLabel?: string;
	empty?: string;
	initialSort?: string;
}) {
	const [query, setQuery] = useState('');
	const [sort, setSort] = useState(initialSort ?? columns[0]?.key ?? '');
	const [descending, setDescending] = useState(false);
	const [page, setPage] = useState(1);
	const [size, setSize] = useState(10);
	const [selected, setSelected] = useState<string[]>([]);
	const resolvedSearchLabel = searchLabel ?? m.table_search_resources();
	const filtered = filterRows(rows, columns, query);
	const column = columns.find((col) => col.key === sort);
	const ordered = [...filtered].sort((a, b) => {
		const av = column?.value(a) ?? '';
		const bv = column?.value(b) ?? '';
		return (
			(typeof av === 'number' && typeof bv === 'number'
				? av - bv
				: String(av).localeCompare(String(bv))) * (descending ? -1 : 1)
		);
	});
	const pages = Math.max(1, Math.ceil(ordered.length / size));
	const currentPage = Math.min(page, pages);
	const visible = ordered.slice((currentPage - 1) * size, currentPage * size);
	const chosen = selected.filter((id) => rows.some((row) => row.id === id));
	const all = visible.length > 0 && visible.every((row) => chosen.includes(row.id));
	function toggle(id: string) {
		setSelected(chosen.includes(id) ? chosen.filter((value) => value !== id) : [...chosen, id]);
	}
	return (
		<div className="overflow-hidden rounded-lg border bg-card">
			<div className="flex flex-wrap items-stretch justify-between gap-3 border-b px-4 py-3.75 md:items-center max-md:*:data-[slot=input-group]:w-full">
				<InputGroup>
					<Search size={15} />
					<InputGroupInput
						aria-label={resolvedSearchLabel}
						placeholder={resolvedSearchLabel}
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setPage(1);
						}}
					/>
					{query && (
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="size-7 text-muted-foreground hover:text-foreground"
							aria-label={m.table_clear_search()}
							onClick={() => setQuery('')}
						>
							<X size={14} />
						</Button>
					)}
				</InputGroup>
				<div className="flex items-center gap-2 flex-wrap">
					{filter}
					{chosen.length > 0 && (
						<>
							<span className="text-xs text-muted-foreground">
								{m.table_selected_count({ count: chosen.length })}
							</span>
							{bulk?.(chosen)}
							<Button variant="outline" onClick={() => setSelected([])}>
								{m.table_clear_selection()}
							</Button>
						</>
					)}
				</div>
			</div>
			<Table>
				<TableHeader>
					<TableRow>
						{bulk && (
							<TableHead className="w-10">
								<Input
									type="checkbox"
									aria-label={m.table_select_all()}
									checked={all}
									onChange={() =>
										setSelected(
											all
												? chosen.filter(
														(id) =>
															!visible.some((row) => row.id === id),
													)
												: [
														...new Set([
															...chosen,
															...visible.map((row) => row.id),
														]),
													],
										)
									}
								/>
							</TableHead>
						)}
						{columns.map((col) => (
							<TableHead
								key={col.key}
								aria-sort={
									sort === col.key
										? descending
											? 'descending'
											: 'ascending'
										: 'none'
								}
							>
								<Button
									type="button"
									variant="ghost"
									className="h-auto gap-1 px-0 py-0 text-xs font-medium text-inherit hover:bg-transparent"
									onClick={() => {
										if (sort === col.key) setDescending(!descending);
										else {
											setSort(col.key);
											setDescending(false);
										}
										setPage(1);
									}}
								>
									{col.label}
									<ChevronDown
										size={12}
										className={cn(
											'transition-transform',
											sort === col.key
												? descending
													? 'rotate-0 opacity-100'
													: 'rotate-180 opacity-100'
												: 'opacity-30',
										)}
									/>
								</Button>
							</TableHead>
						))}
						{actions && (
							<TableHead>
								<span className="sr-only">{m.table_actions_sr()}</span>
							</TableHead>
						)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{visible.map((row) => {
						const rowActions = actions ? actions(row) : undefined;
						const rowLabel = String(columns[0]?.value(row));
						const content = (
							<TableRow
								key={row.id}
								data-state={chosen.includes(row.id) ? 'selected' : undefined}
							>
								{bulk && (
									<TableCell>
										<Input
											type="checkbox"
											checked={chosen.includes(row.id)}
											aria-label={m.table_select_row({ item: rowLabel })}
											onChange={() => toggle(row.id)}
										/>
									</TableCell>
								)}
								{columns.map((col) => (
									<TableCell key={col.key}>
										{col.render?.(row) ?? col.value(row)}
									</TableCell>
								))}
								{rowActions && (
									<TableCell className="text-right">
										<Actions
											label={m.table_actions_for_row({ item: rowLabel })}
											items={rowActions}
										/>
									</TableCell>
								)}
							</TableRow>
						);
						return rowActions ? (
							<ContextMenu.Root key={row.id} modal={false}>
								<ContextMenu.Trigger asChild>{content}</ContextMenu.Trigger>
								<ContextMenu.Portal>
									<ContextMenu.Content className="z-90 min-w-45 rounded-md border bg-popover p-1.25 text-popover-foreground shadow-soft">
										{rowActions.map((action) => (
											<ContextMenu.Item
												key={action.label}
												onSelect={action.onClick}
												disabled={action.disabled}
												className={cn(
													'flex min-h-8 cursor-pointer items-center rounded-sm px-2.5 py-2 text-xs outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
													action.danger &&
														'text-destructive data-highlighted:bg-danger-surface data-highlighted:text-destructive',
												)}
											>
												{action.label}
											</ContextMenu.Item>
										))}
									</ContextMenu.Content>
								</ContextMenu.Portal>
							</ContextMenu.Root>
						) : (
							content
						);
					})}
				</TableBody>
			</Table>
			{visible.length === 0 && <Empty description={empty ?? m.table_empty_filter()} />}
			<div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground [&_button]:px-2.5 [&_button]:text-xs max-md:[&>div]:flex-wrap">
				<p>
					{ordered.length === 0
						? m.table_zero_results()
						: m.table_results_range({
								start: (currentPage - 1) * size + 1,
								end: Math.min(currentPage * size, ordered.length),
								total: ordered.length,
							})}
				</p>
				<div className="flex gap-2 items-center">
					<NativeSelect
						aria-label={m.table_rows_per_page()}
						className="h-8 w-auto min-w-25 py-1 text-xs"
						value={String(size)}
						onChange={(e) => {
							setSize(Number(e.target.value));
							setPage(1);
						}}
					>
						{[10, 25, 50].map((n) => (
							<option key={n} value={n}>
								{m.table_n_per_page({ count: n })}
							</option>
						))}
					</NativeSelect>
					<Button
						variant="outline"
						disabled={currentPage === 1}
						onClick={() => setPage(currentPage - 1)}
					>
						{m.table_previous()}
					</Button>
					<span>
						{currentPage} / {pages}
					</span>
					<Button
						variant="outline"
						disabled={currentPage === pages}
						onClick={() => setPage(currentPage + 1)}
					>
						{m.table_next()}
					</Button>
				</div>
			</div>
		</div>
	);
}

export function ConfirmPhrasePanel({
	phrase,
	inputLabel,
	acknowledgeLabel,
	confirmLabel,
	cancelLabel,
	mismatchMessage,
	pending = false,
	disabled = false,
	error,
	confirmVariant = 'default',
	children,
	onConfirm,
	onCancel,
}: {
	phrase: string;
	inputLabel?: string;
	acknowledgeLabel?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	mismatchMessage?: string;
	pending?: boolean;
	disabled?: boolean;
	error?: unknown;
	confirmVariant?: 'default' | 'outline';
	children?: ReactNode;
	onConfirm: (typedPhrase: string) => void | Promise<void>;
	onCancel?: () => void;
}) {
	const [typed, setTyped] = useState('');
	const [acknowledged, setAcknowledged] = useState(false);
	const [validationError, setValidationError] = useState('');
	const [busy, setBusy] = useState(false);
	const resolvedLabel = inputLabel ?? m.confirm_type_to_confirm({ phrase });

	useEffect(() => {
		setTyped('');
		setAcknowledged(false);
		setValidationError('');
	}, [phrase, resolvedLabel]);

	useEffect(() => {
		if (!acknowledgeLabel) setAcknowledged(false);
	}, [acknowledgeLabel]);

	const activeError = validationError || error;
	const requiresPhraseBeforeClick = !mismatchMessage;
	const isSubmitDisabled =
		disabled ||
		pending ||
		busy ||
		(requiresPhraseBeforeClick && typed !== phrase) ||
		(Boolean(acknowledgeLabel) && !acknowledged);

	async function handleSubmit(event: FormEvent) {
		event.preventDefault();
		if (mismatchMessage && typed !== phrase) {
			setValidationError(mismatchMessage);
			return;
		}
		if (typed !== phrase) return;
		if (acknowledgeLabel && !acknowledged) return;
		setValidationError('');
		setBusy(true);
		try {
			await onConfirm(typed);
		} catch (err) {
			setValidationError(
				err instanceof Error ? err.message : m.confirm_operation_unavailable(),
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
			{children}
			{acknowledgeLabel && (
				<label className="flex items-start gap-2 text-sm">
					<Input
						type="checkbox"
						className="mt-0.5 h-4 w-4"
						checked={acknowledged}
						onChange={(e) => setAcknowledged(e.target.checked)}
					/>
					<span>{acknowledgeLabel}</span>
				</label>
			)}
			<FormField label={resolvedLabel}>
				<Input
					className={INPUT_CLASS}
					required={Boolean(mismatchMessage)}
					value={typed}
					onChange={(e) => {
						setTyped(e.target.value);
						if (validationError) setValidationError('');
					}}
				/>
			</FormField>
			{activeError ? <ErrorState error={activeError} /> : null}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" variant={confirmVariant} disabled={isSubmitDisabled}>
					{confirmLabel ?? m.common_confirm()}
				</Button>
				{onCancel && (
					<Button type="button" variant="outline" onClick={onCancel}>
						{cancelLabel ?? m.common_cancel()}
					</Button>
				)}
			</div>
		</form>
	);
}

export function ConfirmPhraseDialog({
	open,
	onOpenChange,
	title,
	description,
	phrase,
	inputLabel,
	acknowledgeLabel,
	confirmLabel,
	cancelLabel,
	mismatchMessage,
	pending,
	disabled,
	error,
	confirmVariant,
	children,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	phrase: string;
	inputLabel?: string;
	acknowledgeLabel?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	mismatchMessage?: string;
	pending?: boolean;
	disabled?: boolean;
	error?: unknown;
	confirmVariant?: 'default' | 'outline';
	children?: ReactNode;
	onConfirm: (typedPhrase: string) => void | Promise<void>;
}) {
	return (
		<Modal open={open} onOpenChange={onOpenChange} title={title} description={description}>
			<ConfirmPhrasePanel
				phrase={open ? phrase : ''}
				inputLabel={inputLabel}
				acknowledgeLabel={acknowledgeLabel}
				confirmLabel={confirmLabel}
				cancelLabel={cancelLabel}
				mismatchMessage={mismatchMessage}
				pending={pending}
				disabled={disabled}
				error={error}
				confirmVariant={confirmVariant}
				onCancel={() => onOpenChange(false)}
				onConfirm={onConfirm}
			>
				{children}
			</ConfirmPhrasePanel>
		</Modal>
	);
}
