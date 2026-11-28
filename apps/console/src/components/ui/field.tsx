import { Slot } from '@radix-ui/react-slot';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function FieldGroup({
	asChild,
	className,
	...props
}: ComponentProps<'div'> & { asChild?: boolean }) {
	const Component = asChild ? Slot : 'div';
	return (
		<Component
			data-slot="field-group"
			className={cn(
				'flex min-w-0 flex-col gap-[7px] has-[textarea]:col-span-full [&_label]:text-sm [&_label]:font-medium [&>p]:text-xs [&>p]:leading-relaxed [&>p:not([role=alert])]:text-muted-foreground [&>[data-slot=searchable-select-trigger]]:w-full',
				className,
			)}
			{...props}
		/>
	);
}

export function FieldError({ className, ...props }: ComponentProps<'p'>) {
	return (
		<p
			data-slot="field-error"
			role="alert"
			className={cn(
				'rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive',
				className,
			)}
			{...props}
		/>
	);
}
