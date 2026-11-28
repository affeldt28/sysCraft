import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Badge({ className, ...props }: ComponentProps<'span'>) {
	return (
		<span
			data-slot="badge"
			className={cn(
				'inline-flex items-center gap-1.5 rounded-sm px-[7px] py-[3px] text-xs leading-normal whitespace-nowrap',
				className,
			)}
			{...props}
		/>
	);
}
