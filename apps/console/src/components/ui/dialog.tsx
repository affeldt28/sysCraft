import { Dialog as DialogPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import * as m from '@/paraglide/messages';
import { Button } from './button';
import { X } from './icons';

export const Dialog = DialogPrimitive.Root;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

export function DialogOverlay() {
	return (
		<DialogPrimitive.Overlay
			data-slot="dialog-overlay"
			className="fixed inset-0 z-80 bg-overlay"
		/>
	);
}

export function DialogContent({
	children,
	className,
	...props
}: ComponentProps<typeof DialogPrimitive.Content>) {
	return (
		<DialogPrimitive.Portal>
			<DialogOverlay />
			<DialogPrimitive.Content
				data-slot="dialog-content"
				className={cn(
					'fixed top-1/2 left-1/2 z-81 max-h-[90dvh] w-[min(580px,calc(100vw-28px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-card p-[22px] text-foreground shadow-dialog md:p-[26px]',
					className,
				)}
				{...props}
			>
				<DialogPrimitive.Close asChild>
					<Button
						variant="ghost"
						size="icon"
						className="absolute top-4 right-4 rounded-sm p-1.25 text-muted-foreground"
						aria-label={m.ui_close_dialog()}
					>
						<X size={18} />
					</Button>
				</DialogPrimitive.Close>
				{children}
			</DialogPrimitive.Content>
		</DialogPrimitive.Portal>
	);
}
