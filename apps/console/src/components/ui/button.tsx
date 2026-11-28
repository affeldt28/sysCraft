import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
	'group/button inline-flex cursor-pointer shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-colors select-none focus-visible:border-ring active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:border-disabled-border disabled:bg-disabled-background disabled:text-disabled-foreground aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0',
	{
		variants: {
			variant: {
				ghost: 'hover:bg-muted hover:text-foreground',
				default:
					'bg-primary text-primary-foreground hover:bg-primary-hover [&.bg-destructive-fill:hover]:bg-destructive-fill [&.bg-destructive-fill:hover]:brightness-90',
				outline:
					'border-input bg-card hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground [&.text-destructive:hover]:bg-danger-surface [&.text-destructive:hover]:text-destructive',
			},
			size: { default: 'h-9 gap-1.5 px-2.5', icon: 'size-9' },
		},
		defaultVariants: { variant: 'default', size: 'default' },
	},
);
function Button({
	className,
	variant = 'default',
	size = 'default',
	asChild = false,
	...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
	const Comp = asChild ? Slot : 'button';
	return (
		<Comp
			data-slot="button"
			data-variant={variant}
			data-size={size}
			className={cn(buttonVariants({ variant, size, className }))}
			{...props}
		/>
	);
}

export { Button, buttonVariants };
