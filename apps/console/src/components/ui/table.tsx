import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Table({ className, ...props }: ComponentProps<'table'>) {
	return (
		<div data-slot="table-container" className="relative overflow-x-auto">
			<table
				data-slot="table"
				className={cn(
					'w-full border-collapse text-left text-sm whitespace-nowrap',
					className,
				)}
				{...props}
			/>
		</div>
	);
}

export function TableHeader(props: ComponentProps<'thead'>) {
	return <thead data-slot="table-header" {...props} />;
}

export function TableBody(props: ComponentProps<'tbody'>) {
	return <tbody data-slot="table-body" {...props} />;
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
	return (
		<tr
			data-slot="table-row"
			className={cn('hover:bg-muted/45 data-[state=selected]:bg-muted/45', className)}
			{...props}
		/>
	);
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
	return (
		<th
			data-slot="table-head"
			className={cn(
				'border-b bg-muted/40 px-4 py-[13px] text-xs font-medium text-muted-foreground tabular-nums [&>button]:inline-flex [&>button]:items-center [&>button]:gap-[7px]',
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
				'border-b px-4 py-[13px] tabular-nums [tr:last-child>&]:border-b-0 [&_a]:font-medium [&_a]:text-accent-text [&_a:hover]:underline [&_a:hover]:underline-offset-3',
				className,
			)}
			{...props}
		/>
	);
}
