import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { Input } from './input';

export function InputGroup({ className, ...props }: ComponentProps<'div'>) {
	return (
		<div
			data-slot="input-group"
			className={cn(
				'flex min-w-0 max-w-full items-center gap-2 rounded-md border border-input bg-card px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring',
				className,
			)}
			{...props}
		/>
	);
}

export function InputGroupInput({ className, ...props }: ComponentProps<typeof Input>) {
	return (
		<Input
			className={cn(
				'w-full min-w-0 border-0 bg-transparent px-0 focus-visible:outline-none!',
				className,
			)}
			{...props}
		/>
	);
}
