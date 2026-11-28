import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { fieldControl } from './input';

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
	return (
		<textarea
			data-slot="textarea"
			className={cn(fieldControl, 'font-mono text-[13px] leading-relaxed', className)}
			{...props}
		/>
	);
}
