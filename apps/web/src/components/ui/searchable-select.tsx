import { Select } from 'radix-ui';
import { Children, isValidElement, type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from './icon';

// Adapted from Company Run v2's searchable participant and country selects.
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
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState('');
	const input = useRef<HTMLInputElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const options = Children.toArray(children)
		.filter(isValidElement<{ value?: string | number; children: ReactNode }>)
		.map((option) => ({
			value: String(option.props.value ?? option.props.children),
			label: option.props.children,
		}));
	const visible = options.filter((option) =>
		String(option.label).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
	);
	const selected = options.find((option) => option.value === String(value));
	// Radix reserves the empty string for clearing the selection.
	const encode = (v: string) => (v === '' ? '__ferrix_empty__' : v);
	useEffect(() => {
		if (!open) return;
		const frame = requestAnimationFrame(() => input.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [open]);
	return (
		<Select.Root
			name={name}
			value={String(value)}
			required={required}
			disabled={disabled}
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setSearch('');
			}}
			onValueChange={(next) => {
				if (next) onChange({ target: { value: next === '__ferrix_empty__' ? '' : next } });
			}}
		>
			<Select.Trigger
				id={id}
				aria-label={label}
				className={`searchable-select-trigger ${className ?? ''}`}
			>
				<Select.Value>{selected?.label ?? 'Select an option'}</Select.Value>
				<Select.Icon>
					<Icon name="chevron-down" size={14} />
				</Select.Icon>
			</Select.Trigger>
			<Select.Portal>
				<Select.Content
					ref={content}
					position="popper"
					sideOffset={5}
					className="searchable-select-content"
				>
					<div className="searchable-select-search">
						<Icon name="search" size={15} />
						<input
							ref={input}
							aria-label="Search options"
							placeholder="Search…"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							onPointerDown={(event) => event.stopPropagation()}
							onKeyDown={(event) => {
								if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
									event.preventDefault();
									const items =
										content.current?.querySelectorAll<HTMLElement>(
											'[role="option"]',
										);
									(event.key === 'ArrowDown'
										? items?.[0]
										: items?.[items.length - 1]
									)?.focus();
								}
								if (event.key !== 'Escape' && event.key !== 'Tab')
									event.stopPropagation();
							}}
						/>
					</div>
					<Select.Viewport className="searchable-select-options">
						{visible.map((option) => (
							<Select.Item
								key={option.value}
								value={encode(option.value)}
								className="searchable-select-option"
							>
								<Select.ItemText>{option.label}</Select.ItemText>
								<Select.ItemIndicator>
									<Icon name="check" size={14} />
								</Select.ItemIndicator>
							</Select.Item>
						))}
						{visible.length === 0 && (
							<p className="searchable-select-empty" role="status">
								No results found
							</p>
						)}
					</Select.Viewport>
				</Select.Content>
			</Select.Portal>
		</Select.Root>
	);
}
