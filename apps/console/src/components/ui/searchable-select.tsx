import { Popover } from 'radix-ui';
import {
	Children,
	isValidElement,
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from 'react';
import { m } from '@/paraglide/messages';
import { Icon } from './icon';

// Search belongs in a named dialog, with options inside their own listbox.
export function SearchableSelect({
	children,
	value,
	onChange,
	id,
	name,
	required,
	disabled,
	className,
	'aria-label': label,
}: {
	children: ReactNode;
	value: string | number;
	onChange: (event: { target: { value: string } }) => void;
	id?: string;
	name?: string;
	required?: boolean;
	disabled?: boolean;
	className?: string;
	'aria-label'?: string;
}) {
	const [open, setOpen] = useState(false),
		[search, setSearch] = useState(''),
		[invalid, setInvalid] = useState(false);
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	useEffect(() => {
		if (value) setInvalid(false);
	}, [value]);
	const popupId = useId(),
		errorId = useId();
	const trigger = useRef<HTMLButtonElement>(null),
		input = useRef<HTMLInputElement>(null),
		list = useRef<HTMLDivElement>(null);
	const options = Children.toArray(children)
		.filter(
			isValidElement<{ value?: string | number; children: ReactNode; disabled?: boolean }>,
		)
		.map((option) => ({
			value: String(option.props.value ?? option.props.children),
			label: option.props.children,
			disabled: Boolean(option.props.disabled),
		}));
	const selected = options.find((option) => option.value === String(value));
	const visible = options.filter((option) =>
		String(option.label).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
	);
	function choose(next: string) {
		onChange({ target: { value: next } });
		setInvalid(false);
		setOpen(false);
		setSearch('');
	}
	function navigate(event: KeyboardEvent<HTMLElement>) {
		if (event.currentTarget === input.current && ['Home', 'End'].includes(event.key)) return;
		const entries = [
			...(list.current?.querySelectorAll<HTMLButtonElement>(
				'[role="option"]:not(:disabled):not([aria-disabled="true"])',
			) ?? []),
		];
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		const current = entries.indexOf(document.activeElement as HTMLButtonElement);
		const index =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? entries.length - 1
					: event.key === 'ArrowDown'
						? (current + 1) % entries.length
						: current <= 0
							? entries.length - 1
							: current - 1;
		entries[index]?.focus();
	}
	return (
		<>
			<Popover.Root
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) setSearch('');
				}}
			>
				<Popover.Trigger asChild>
					<button
						ref={trigger}
						type="button"
						role="combobox"
						aria-haspopup="dialog"
						aria-controls={open ? popupId : undefined}
						aria-expanded={open}
						aria-label={label}
						aria-required={required || undefined}
						aria-invalid={invalid || undefined}
						aria-describedby={invalid ? errorId : undefined}
						disabled={disabled || !ready}
						id={id}
						data-slot="searchable-select-trigger"
						className={`inline-flex min-h-9 max-w-full cursor-pointer items-center justify-between gap-3 rounded-md border border-input bg-background px-[11px] py-[7px] text-left text-[13px] text-foreground aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 [&>span:first-child]:min-w-0 [&>span:first-child]:truncate [&>span:last-child]:shrink-0 [label.block>&]:mt-2 [label.block>&]:flex [label.block>&]:w-full ${className ?? ''}`}
					>
						<span>{selected?.label ?? m.select_placeholder()}</span>
						<span aria-hidden="true">
							<Icon name="chevron-down" size={14} />
						</span>
					</button>
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Content
						id={popupId}
						role="dialog"
						aria-label={label ? m.select_options_for({ label }) : m.select_options()}
						align="start"
						sideOffset={5}
						collisionPadding={12}
						className="z-100 max-h-[var(--radix-popover-content-available-height)] w-max min-w-[max(200px,var(--radix-popover-trigger-width))] max-w-[calc(100vw-24px)] overflow-hidden rounded-md border bg-background text-foreground shadow-soft"
						onOpenAutoFocus={(event) => {
							event.preventDefault();
							input.current?.focus();
						}}
					>
						<div className="flex items-center gap-2 border-b px-2.5 py-2 [&>input]:w-full [&>input]:min-w-0 [&>input]:border-0 [&>input]:bg-transparent [&>input]:py-1 [&>input]:text-[13px] [&>input]:outline-none!">
							<Icon name="search" size={15} />
							<input
								ref={input}
								aria-label={m.select_search_aria()}
								placeholder={m.select_search_placeholder()}
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								onKeyDown={navigate}
							/>
						</div>
						<div
							ref={list}
							role="listbox"
							aria-label={
								label ? m.select_available_for({ label }) : m.select_available()
							}
							className="max-h-[260px] overflow-y-auto p-1"
							onKeyDown={navigate}
						>
							{visible.map((option) => (
								<button
									type="button"
									key={option.value}
									role="option"
									tabIndex={-1}
									aria-selected={String(value) === option.value}
									aria-disabled={option.disabled || undefined}
									disabled={option.disabled}
									data-disabled={option.disabled ? '' : undefined}
									className="flex min-h-8 w-full cursor-pointer items-center justify-between gap-4 rounded-sm p-2 text-left text-[13px] outline-none enabled:hover:bg-accent enabled:hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:-outline-offset-2! disabled:cursor-not-allowed disabled:opacity-50"
									onClick={() => choose(option.value)}
								>
									<span>{option.label}</span>
									{String(value) === option.value && (
										<Icon name="check" size={14} />
									)}
								</button>
							))}
							{visible.length === 0 && (
								<div
									role="option"
									aria-selected="false"
									aria-disabled="true"
									className="px-3 py-5 text-center text-[13px] text-muted-foreground"
								>
									<p role="status">{m.select_no_results()}</p>
								</div>
							)}
						</div>
					</Popover.Content>
				</Popover.Portal>
			</Popover.Root>
			{(name || required) && (
				<select
					hidden
					aria-hidden="true"
					name={name}
					required={required}
					disabled={disabled}
					value={String(value)}
					onChange={(event) => choose(event.target.value)}
					onInvalid={(event) => {
						event.preventDefault();
						setInvalid(true);
						trigger.current?.focus();
					}}
				>
					{!options.some((option) => option.value === '') && <option value="" />}
					{options.map((option) => (
						<option key={option.value} value={option.value} disabled={option.disabled}>
							{option.label}
						</option>
					))}
				</select>
			)}
			{invalid && (
				<p
					id={errorId}
					role="alert"
					className="rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive mt-2"
				>
					{m.select_required()}
				</p>
			)}
		</>
	);
}
