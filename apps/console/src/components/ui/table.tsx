import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Table({ className, ...props }: ComponentProps<'table'>) {
	return (
		<div data-slot="table-container" className="relative w-full overflow-x-auto">
			<table
				data-slot="table"
				className={cn('w-full border-collapse text-left text-sm', className)}
				{...props}
			/>
		</div>
	);
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
	return (
		<thead
			data-slot="table-header"
			className={cn('border-b border-border bg-muted', className)}
			{...props}
		/>
	);
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
	return (
		<tbody
			data-slot="table-body"
			className={cn('[&_tr:last-child]:border-b-0', className)}
			{...props}
		/>
	);
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
	return (
		<tr
			data-slot="table-row"
			className={cn(
				'border-b border-border hover:bg-muted/45 data-[state=selected]:bg-muted',
				className,
			)}
			{...props}
		/>
	);
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
	return (
		<th
			data-slot="table-head"
			className={cn(
				'px-4 py-[13px] align-middle text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums [&>button]:inline-flex [&>button]:items-center [&>button]:gap-[7px]',
				className,
			)}
			{...props}
		/>
	);
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
	return (
		<td
			data-slot="table-cell"
			className={cn(
				'px-4 py-[13px] align-middle whitespace-nowrap tabular-nums [&_a]:font-medium [&_a]:text-accent-text [&_a:hover]:underline [&_a:hover]:underline-offset-3',
				className,
			)}
			{...props}
		/>
	);
}
