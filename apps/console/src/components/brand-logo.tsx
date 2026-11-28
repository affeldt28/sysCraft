import { cn } from '@/lib/utils';

/** Variants retain the official symbol and an outlined Space Grotesk wordmark. */
export function BrandLogo({
	compact = false,
	variant = 'full',
	theme = 'auto',
	presentation = 'navigation',
}: {
	compact?: boolean;
	variant?: 'full' | 'icon';
	theme?: 'auto' | 'light' | 'dark';
	presentation?: 'navigation' | 'auth';
}) {
	const iconOnly = compact || variant === 'icon';
	const asset = iconOnly ? 'icon' : 'logo';
	const size = iconOnly
		? presentation === 'auth'
			? 'size-12'
			: 'size-8'
		: presentation === 'auth'
			? 'h-14 w-auto max-w-[200px]'
			: 'h-12 w-auto max-w-[176px]';
	return (
		<span
			data-slot="brand-logo"
			className="inline-flex min-w-0 shrink-0 items-center"
			role="img"
			aria-label={iconOnly ? 'SysCraft' : 'sysCraft'}
			data-theme={theme}
			data-variant={iconOnly ? 'icon' : 'full'}
			data-presentation={presentation}
		>
			<img
				className={cn(
					size,
					theme === 'auto' ? 'block dark:hidden' : theme === 'light' ? 'block' : 'hidden',
				)}
				src={`/brand/${asset}-light.svg`}
				alt=""
				aria-hidden="true"
			/>
			<img
				className={cn(
					size,
					theme === 'auto' ? 'hidden dark:block' : theme === 'dark' ? 'block' : 'hidden',
				)}
				src={`/brand/${asset}-dark.svg`}
				alt=""
				aria-hidden="true"
			/>
		</span>
	);
}
