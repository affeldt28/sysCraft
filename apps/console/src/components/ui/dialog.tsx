import { Dialog as DialogPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { X } from './icons';

export const Dialog = DialogPrimitive.Root;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

export function DialogOverlay() {
	return <DialogPrimitive.Overlay data-slot="dialog-overlay" className="dialog-overlay" />;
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
				className={cn('dialog-content', className)}
				{...props}
			>
				<DialogPrimitive.Close asChild>
					<Button
						variant="ghost"
						size="icon"
						className="dialog-close"
						aria-label="Close dialog"
					>
						<X size={18} />
					</Button>
				</DialogPrimitive.Close>
				{children}
			</DialogPrimitive.Content>
		</DialogPrimitive.Portal>
	);
}
