import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const fieldControl =
	'min-w-0 max-w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm text-foreground placeholder:text-muted-foreground aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-60';

export function Input({ className, type, ...props }: ComponentProps<'input'>) {
	return (
		<input
			data-slot="input"
			type={type}
			className={cn(
				type === 'checkbox'
					? 'size-4 cursor-pointer accent-primary disabled:cursor-not-allowed'
					: fieldControl,
				className,
			)}
			{...props}
		/>
	);
}
