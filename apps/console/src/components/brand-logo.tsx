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
	return (
		<span
			className="brand-logo"
			role="img"
			aria-label={iconOnly ? 'SysCraft' : 'sysCraft'}
			data-theme={theme}
			data-variant={iconOnly ? 'icon' : 'full'}
			data-presentation={presentation}
		>
			<img
				className="brand-on-light"
				src={`/brand/${asset}-light.svg`}
				alt=""
				aria-hidden="true"
			/>
			<img
				className="brand-on-dark"
				src={`/brand/${asset}-dark.svg`}
				alt=""
				aria-hidden="true"
			/>
		</span>
	);
}
