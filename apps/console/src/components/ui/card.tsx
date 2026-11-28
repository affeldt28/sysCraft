import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: ComponentProps<'section'>) {
	return (
		<section
			data-slot="card"
			className={cn('min-w-0 rounded-lg border bg-card', className)}
			{...props}
		/>
	);
}

export function CardHeader(props: ComponentProps<'div'>) {
	return (
		<div
			data-slot="card-header"
			className="m-0 rounded-t-lg border-b bg-card px-5 py-4"
			{...props}
		/>
	);
}

export function CardTitle(props: ComponentProps<'h2'>) {
	return <h2 data-slot="card-title" {...props} />;
}

export function CardDescription(props: ComponentProps<'p'>) {
	return (
		<p data-slot="card-description" className="mt-1 text-xs text-muted-foreground" {...props} />
	);
}

export function CardContent(props: ComponentProps<'div'>) {
	return <div data-slot="card-content" className="flow-root min-w-0 p-5" {...props} />;
}
