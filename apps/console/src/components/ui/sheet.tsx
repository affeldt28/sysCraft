import { Dialog as Sheet } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import * as m from '@/paraglide/messages';
import { Button } from './button';
import { X } from './icons';

export const SheetRoot = Sheet.Root;
export const SheetTrigger = Sheet.Trigger;
export const SheetTitle = Sheet.Title;
export const SheetDescription = Sheet.Description;

export function SheetContent({
	children,
	className,
	...props
}: ComponentProps<typeof Sheet.Content>) {
	return (
		<Sheet.Portal>
			<Sheet.Overlay className="fixed inset-0 z-80 bg-overlay" />
			<Sheet.Content
				data-slot="sheet-content"
				className={cn(
					'fixed inset-y-0 left-0 z-[81] flex w-64 max-w-full flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground',
					className,
				)}
				{...props}
			>
				<Sheet.Close asChild>
					<Button
						variant="ghost"
						size="icon"
						className="absolute top-2 right-2"
						aria-label={m.ui_close_navigation()}
					>
						<X size={18} />
					</Button>
				</Sheet.Close>
				{children}
			</Sheet.Content>
		</Sheet.Portal>
	);
}
