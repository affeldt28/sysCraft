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
						className={`searchable-select-trigger ${className ?? ''}`}
					>
						<span>{selected?.label ?? 'Select an option'}</span>
						<span aria-hidden="true">
							<Icon name="chevron-down" size={14} />
						</span>
					</button>
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Content
						id={popupId}
						role="dialog"
						aria-label={label ? `${label} options` : 'Select options'}
						align="start"
						sideOffset={5}
						collisionPadding={12}
						className="searchable-select-content"
						onOpenAutoFocus={(event) => {
							event.preventDefault();
							input.current?.focus();
						}}
					>
						<div className="searchable-select-search">
							<Icon name="search" size={15} />
							<input
								ref={input}
								aria-label="Search options"
								placeholder="Search…"
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								onKeyDown={navigate}
							/>
						</div>
						<div
							ref={list}
							role="listbox"
							aria-label={label ? `Available ${label}` : 'Available options'}
							className="searchable-select-options"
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
									className="searchable-select-option"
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
									className="searchable-select-empty"
								>
									<p role="status">No results found</p>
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
				<p id={errorId} role="alert" className="form-error mt-2">
					Choose an option.
				</p>
			)}
		</>
	);
}
