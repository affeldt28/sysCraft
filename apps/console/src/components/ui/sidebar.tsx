import { Slot } from '@radix-ui/react-slot';
import { type ComponentProps, type ReactNode, useEffect } from 'react';
import { cn } from '@/lib/utils';
import * as m from '@/paraglide/messages';
import { Button } from './button';
import { Menu, PanelLeftClose, PanelLeftOpen } from './icons';
import { SheetContent, SheetDescription, SheetRoot, SheetTitle, SheetTrigger } from './sheet';

export function SidebarProvider({
	collapsed,
	children,
}: {
	collapsed: boolean;
	children: ReactNode;
}) {
	return (
		<div
			data-slot="sidebar-wrapper"
			data-state={collapsed ? 'collapsed' : 'expanded'}
			className="flex min-h-svh w-full"
		>
			{children}
		</div>
	);
}

export function Sidebar({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
	return (
		<aside
			id="desktop-sidebar"
			data-slot="sidebar"
			data-collapsible={collapsed ? 'icon' : undefined}
			className={cn(
				'sticky top-0 hidden h-svh shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] motion-reduce:transition-none md:flex',
				collapsed ? 'w-14' : 'w-56 xl:w-60',
			)}
		>
			{children}
		</aside>
	);
}

export function SidebarSheet({
	open,
	onOpenChange,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	useEffect(() => {
		const desktop = window.matchMedia('(min-width: 48rem)');
		const closeOnDesktop = () => {
			if (desktop.matches) onOpenChange(false);
		};
		desktop.addEventListener('change', closeOnDesktop);
		return () => desktop.removeEventListener('change', closeOnDesktop);
	}, [onOpenChange]);

	return (
		<SheetRoot open={open} onOpenChange={onOpenChange}>
			<SheetTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					className="md:hidden"
					aria-label={m.ui_open_navigation()}
				>
					<Menu size={17} />
				</Button>
			</SheetTrigger>
			<SheetContent>
				<SheetTitle className="sr-only">{m.ui_navigation_title()}</SheetTitle>
				<SheetDescription className="sr-only">{m.ui_navigation_desc()}</SheetDescription>
				{children}
			</SheetContent>
		</SheetRoot>
	);
}

export function SidebarTrigger({
	collapsed,
	onClick,
}: {
	collapsed: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="icon"
			className="hidden md:inline-flex"
			aria-label={collapsed ? m.ui_expand_sidebar() : m.ui_collapse_sidebar()}
			aria-controls="desktop-sidebar"
			aria-expanded={!collapsed}
			onClick={onClick}
		>
			{collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
		</Button>
	);
}

export function SidebarInset({ children }: { children: ReactNode }) {
	return (
		<div data-slot="sidebar-inset" className="flex min-w-0 flex-1 flex-col">
			{children}
		</div>
	);
}

export function SidebarMenuButton({
	asChild,
	isActive,
	className,
	...props
}: ComponentProps<'button'> & { asChild?: boolean; isActive?: boolean }) {
	const Component = asChild ? Slot : 'button';
	return (
		<Component
			data-slot="sidebar-menu-button"
			data-active={isActive}
			className={cn(
				'flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:z-10 data-[active=true]:shadow-[inset_3px_0_var(--primary)] data-[active=true]:bg-sidebar-accent data-[active=true]:font-semibold data-[active=true]:text-sidebar-accent-foreground [&_svg]:shrink-0',
				className,
			)}
			{...props}
		/>
	);
}
