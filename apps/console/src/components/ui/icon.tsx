import type { SVGProps } from 'react';
import type { IconName } from './icons/name';
import sprite from './icons/sprite.svg';

/** Uses the typed SVG sprite generated from other/svg-icons. */
export function Icon({
	name,
	size = 16,
	title,
	...props
}: SVGProps<SVGSVGElement> & { name: IconName; size?: number; title?: string }) {
	return (
		<svg
			width={size}
			height={size}
			aria-hidden={title ? undefined : true}
			role={title ? 'img' : undefined}
			{...props}
		>
			{title && <title>{title}</title>}
			<use href={`${sprite}#${name}`} />
		</svg>
	);
}
