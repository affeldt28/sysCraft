import { Link } from '@tanstack/react-router';
import { AlertDialog, ContextMenu } from 'radix-ui';
import { createContext, type FormEvent, type ReactNode, useContext, useId, useState } from 'react';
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
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldError, FieldGroup } from '@/components/ui/field';
import {
	Check,
	ChevronDown,
	Inbox,
	LoaderCircle,
	MoreHorizontal,
	Search,
	X,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupInput } from '@/components/ui/input-group';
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
import { useMock } from '@/lib/mock/context';
import { delay } from '@/lib/mock/service';
import { cn } from '@/lib/utils';
import { type Confirmation, Feedback } from './feedback-context';

export function NavLink({
	href,
	children,
	className,
	onClick,
}: {
	href: string;
	children: ReactNode;
	className?: string;
	onClick?: () => void;
}) {
	return (
		<Link to={href as '/'} onClick={onClick} className={className}>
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
		<div className="mb-5 flex flex-col items-start justify-between gap-[18px] md:mb-6 md:flex-row md:items-center md:max-[68.8125rem]:flex-wrap max-md:[&>div]:min-w-0 max-md:[&>div]:max-w-full max-md:[&_h1]:wrap-anywhere max-md:[&_h1]:text-[1.45rem]">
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
export function Badge({ status }: { status: string }) {
	const positive = ['Running', 'Connected', 'Completed', 'Healthy', 'Success', 'Enabled', 'Read'];
	const informational = ['Queued', 'Pending', 'Read only'];
	const negative = ['Failed', 'Error', 'Unhealthy', 'Denied', 'Blocked'];
	const warning = [
		'Installing',
		'Removing',
		'Deploying',
		'Creating',
		'Restoring',
		'Unavailable',
		'Unread',
	];
	return (
		<StatusBadge
			className={cn(
				positive.some((label) => label.toLowerCase() === status.toLowerCase())
					? 'bg-success-surface text-success'
					: negative.some((label) => label.toLowerCase() === status.toLowerCase())
						? 'bg-danger-surface text-destructive'
						: informational.some(
									(label) => label.toLowerCase() === status.toLowerCase(),
								)
							? 'bg-info-surface text-info'
							: warning.some((label) => label.toLowerCase() === status.toLowerCase())
								? 'bg-warning-surface text-warning'
								: 'bg-muted text-muted-foreground',
			)}
		>
			<span
				aria-hidden="true"
				className="inline-block size-1.25 shrink-0 rounded-full bg-current"
			/>
			{status}
		</StatusBadge>
	);
}
export function Usage({ value, label }: { value: number; label?: string }) {
	return (
		<div className="min-w-[85px] max-w-[180px]">
			<div className="flex justify-between gap-4 text-xs">
				<span>{label}</span>
				<span className="tabular-nums">{value}%</span>
			</div>
			<div className="mt-1.5 h-[3px] overflow-hidden rounded-sm bg-muted [&>div]:h-full [&>div]:rounded-sm [&>div]:bg-chart-1">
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
	detail: string;
	icon?: ReactNode;
}) {
	return (
		<div className="min-w-0 rounded-lg border bg-card px-5 py-[18px]">
			<div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
				<span>{label}</span>
				{icon}
			</div>
			<p className="text-3xl font-semibold tracking-tight mt-4 tabular-nums">{value}</p>
			<p className="mt-2 text-xs text-muted-foreground">{detail}</p>
		</div>
	);
}
export function Empty({
	title = 'No results found',
	description = 'Try another search or create your first resource.',
	children,
}: {
	title?: string;
	description?: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-muted-foreground [&>h3]:text-base [&>h3]:font-semibold [&>h3]:text-foreground [&>p]:max-w-[52ch] [&>p]:text-[13px]">
			<Inbox size={26} aria-hidden="true" />
			<h3>{title}</h3>
			<p>{description}</p>
			{children}
		</div>
	);
}
export function Tabs({
	items,
	active,
	label = 'Page sections',
}: {
	items: { label: string; href: string }[];
	active: string;
	label?: string;
}) {
	return (
		<nav
			aria-label={label}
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
	submit = 'Save changes',
	successMessage = 'Settings saved.',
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
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [saved, setSaved] = useState(false);
	async function save(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError('');
		setSaved(false);
		try {
			await delay(350);
			await onSave(values);
			setSaved(true);
		} catch (error) {
			setError(error instanceof Error ? error.message : 'Unable to save. Try again.');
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
							setSaved(false);
						}}
					/>
				))}
			</div>
			{children}
			{error && <FieldError>{error}</FieldError>}
			<div className="flex items-center gap-3">
				<Button type="submit" disabled={busy}>
					{busy && <LoaderCircle size={14} className="animate-spin" />}
					{busy ? 'Saving…' : submit}
				</Button>
				{saved && (
					<p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">
						{successMessage}
					</p>
				)}
			</div>
		</form>
	);
}
export function Modal({
	open,
	onOpenChange,
	title,
	description,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogTitle className="pr-8 text-lg font-semibold">{title}</DialogTitle>
				<DialogDescription className="mt-2 mb-6 text-sm text-muted-foreground">
					{description ?? 'Review the details before continuing.'}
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
	label = 'Resource actions',
	trigger,
}: {
	items: Action[];
	label?: string;
	trigger?: ReactNode;
}) {
	return (
		<DropdownMenu modal={false}>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" size={trigger ? 'default' : 'icon'} aria-label={label}>
					{trigger ?? <MoreHorizontal size={16} />}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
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
export function FeedbackProvider({ children }: { children: ReactNode }) {
	const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
	const [toast, setToast] = useState('');
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	async function run(action: () => void | Promise<unknown>, message = 'Action completed.') {
		setBusy(true);
		try {
			await action();
			setToast(message);
			return true;
		} catch (error) {
			setToast(error instanceof Error ? error.message : 'Action failed. Please try again.');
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
			setToast('Action completed.');
		} catch (error) {
			setError(error instanceof Error ? error.message : 'Action failed.');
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
				notify: setToast,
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
					<AlertDialog.Content className="fixed top-1/2 left-1/2 z-81 max-h-[90dvh] w-[min(580px,calc(100vw-28px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-card p-[22px] text-foreground shadow-dialog md:p-[26px] max-w-md">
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
									Cancel
								</Button>
							</AlertDialog.Cancel>
							<Button
								onClick={accept}
								disabled={busy}
								className="bg-destructive-fill text-primary-foreground"
							>
								{busy ? 'Working…' : (confirmation?.label ?? 'Confirm')}
							</Button>
						</div>
					</AlertDialog.Content>
				</AlertDialog.Portal>
			</AlertDialog.Root>
			{toast && (
				<div
					role="status"
					className="fixed right-4 bottom-4 z-100 flex max-w-[min(460px,calc(100vw-32px))] items-center gap-2.5 rounded-md border bg-card px-4 py-3.5 text-xs shadow-soft md:right-6 md:bottom-6 [&>button]:ml-3"
				>
					<Check size={17} />
					<span>{toast}</span>
					<button onClick={() => setToast('')} aria-label="Dismiss notification">
						<X size={16} />
					</button>
				</div>
			)}
		</Feedback.Provider>
	);
}
export function useFeedback() {
	const context = useContext(Feedback);
	if (!context) throw new Error('FeedbackProvider is required');
	return context;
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
	searchLabel = 'Search resources',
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
	const [size, setSize] = useState(5);
	const [selected, setSelected] = useState<string[]>([]);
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
			<div className="flex flex-wrap items-stretch justify-between gap-3 border-b px-4 py-[15px] md:items-center max-md:[&>[data-slot=input-group]]:w-full">
				<InputGroup>
					<Search size={15} />
					<InputGroupInput
						aria-label={searchLabel}
						placeholder={searchLabel}
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setPage(1);
						}}
					/>
					{query && (
						<button aria-label="Clear search" onClick={() => setQuery('')}>
							<X size={14} />
						</button>
					)}
				</InputGroup>
				<div className="flex items-center gap-2 flex-wrap">
					{filter}
					{chosen.length > 0 && (
						<>
							<span className="text-xs text-muted-foreground">
								{chosen.length} selected
							</span>
							{bulk?.(chosen)}
							<Button variant="outline" onClick={() => setSelected([])}>
								Clear selection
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
									aria-label="Select all on this page"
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
								<button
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
										className={sort === col.key ? 'opacity-100' : 'opacity-30'}
									/>
								</button>
							</TableHead>
						))}
						{actions && (
							<TableHead>
								<span className="sr-only">Actions</span>
							</TableHead>
						)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{visible.map((row) => {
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
											aria-label={`Select ${String(columns[0]?.value(row))}`}
											onChange={() => toggle(row.id)}
										/>
									</TableCell>
								)}
								{columns.map((col) => (
									<TableCell key={col.key}>
										{col.render?.(row) ?? col.value(row)}
									</TableCell>
								))}
								{actions && (
									<TableCell className="text-right">
										<Actions
											label={`Actions for ${String(columns[0]?.value(row))}`}
											items={actions(row)}
										/>
									</TableCell>
								)}
							</TableRow>
						);
						return actions ? (
							<ContextMenu.Root key={row.id} modal={false}>
								<ContextMenu.Trigger asChild>{content}</ContextMenu.Trigger>
								<ContextMenu.Portal>
									<ContextMenu.Content className="z-90 min-w-[180px] rounded-md border bg-popover p-1.25 text-popover-foreground shadow-soft">
										{actions(row).map((action) => (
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
			{visible.length === 0 && (
				<Empty description={empty ?? 'Try a different search or filter.'} />
			)}
			<div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground [&_button]:px-2.5 [&_button]:text-xs max-md:[&>div]:flex-wrap">
				<p>
					{ordered.length === 0
						? '0 results'
						: `${(currentPage - 1) * size + 1}–${Math.min(currentPage * size, ordered.length)} of ${ordered.length} results`}
				</p>
				<div className="flex gap-2 items-center">
					<SearchableSelect
						aria-label="Rows per page"
						value={size}
						onChange={(e) => {
							setSize(Number(e.target.value));
							setPage(1);
						}}
					>
						{[5, 10, 20].map((n) => (
							<option key={n} value={n}>
								{n} / page
							</option>
						))}
					</SearchableSelect>
					<Button
						variant="outline"
						disabled={currentPage === 1}
						onClick={() => setPage(currentPage - 1)}
					>
						Previous
					</Button>
					<span>
						{currentPage} / {pages}
					</span>
					<Button
						variant="outline"
						disabled={currentPage === pages}
						onClick={() => setPage(currentPage + 1)}
					>
						Next
					</Button>
				</div>
			</div>
		</div>
	);
}
export function DateText({ value }: { value: string }) {
	const { state } = useMock();
	const date = new Date(value);
	const locale = state.settings.language === 'Deutsch' ? 'de-DE' : 'en-GB';
	const day =
		state.settings.dateFormat === 'YYYY-MM-DD'
			? date.toISOString().slice(0, 10)
			: new Intl.DateTimeFormat(locale, {
					timeZone: 'UTC',
					day: '2-digit',
					month: 'short',
					year: 'numeric',
				}).format(date);
	const time = new Intl.DateTimeFormat(locale, {
		timeZone: 'UTC',
		hour: '2-digit',
		minute: '2-digit',
		hour12: state.settings.timeFormat === '12 hour',
	}).format(date);
	return (
		<time dateTime={value}>
			{day} · {time}
		</time>
	);
}
