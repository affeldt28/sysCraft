import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import * as m from '@/paraglide/messages';
import { ChevronRight } from './icons';

export function Breadcrumb(props: ComponentProps<'nav'>) {
	return <nav aria-label={m.ui_breadcrumb_aria()} data-slot="breadcrumb" {...props} />;
}

export function BreadcrumbList(props: ComponentProps<'ol'>) {
	return (
		<ol
			data-slot="breadcrumb-list"
			className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
			{...props}
		/>
	);
}

export function BreadcrumbItem({ className, ...props }: ComponentProps<'li'>) {
	return <li data-slot="breadcrumb-item" className={cn('min-w-0', className)} {...props} />;
}

export function BreadcrumbPage(props: ComponentProps<'span'>) {
	return (
		<span
			data-slot="breadcrumb-page"
			aria-current="page"
			className="block truncate text-foreground"
			{...props}
		/>
	);
}

export function BreadcrumbSeparator({ className }: { className?: string }) {
	return (
		<li aria-hidden="true" className={cn('shrink-0', className)}>
			<ChevronRight size={12} />
		</li>
	);
}
