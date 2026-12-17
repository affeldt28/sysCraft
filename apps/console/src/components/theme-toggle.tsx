import { useEffect, useState } from 'react';
import { Moon, Sun } from '@/components/ui/icons';
import { m } from '@/paraglide/messages';
import { Button } from './ui/button';
import { NativeSelect } from './ui/native-select';

type Theme = 'light' | 'dark' | 'system';
function useTheme() {
	const [ready, setReady] = useState(false);
	const [theme, setTheme] = useState<Theme>('system');
	const [dark, setDark] = useState(false);
	useEffect(() => {
		const media = window.matchMedia('(prefers-color-scheme: dark)');
		const sync = (event?: Event) => {
			let preference: Theme =
				document.documentElement.dataset.themePreference === 'light'
					? 'light'
					: document.documentElement.dataset.themePreference === 'dark'
						? 'dark'
						: 'system';
			if (!document.documentElement.dataset.themePreference || event?.type === 'storage') {
				try {
					const saved = localStorage.getItem('syscraft-theme');
					preference = saved === 'light' || saved === 'dark' ? saved : 'system';
				} catch {
					/* Storage is optional. */
				}
			}
			document.documentElement.dataset.themePreference = preference;
			const resolved = preference === 'dark' || (preference === 'system' && media.matches);
			document.documentElement.classList.toggle('dark', resolved);
			setTheme(preference);
			setDark(resolved);
		};
		sync();
		setReady(true);
		media.addEventListener('change', sync);
		window.addEventListener('storage', sync);
		window.addEventListener('syscraft-theme-change', sync);
		return () => {
			media.removeEventListener('change', sync);
			window.removeEventListener('storage', sync);
			window.removeEventListener('syscraft-theme-change', sync);
		};
	}, []);
	function update(next: Theme) {
		document.documentElement.dataset.themePreference = next;
		try {
			localStorage.setItem('syscraft-theme', next);
		} catch {
			/* Storage is optional. */
		}
		const resolved =
			next === 'dark' ||
			(next === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
		document.documentElement.classList.toggle('dark', resolved);
		setTheme(next);
		setDark(resolved);
		window.dispatchEvent(new Event('syscraft-theme-change'));
	}
	return { theme, dark, ready, update };
}
export function ThemeToggle() {
	const { dark, ready, update } = useTheme();
	return (
		<Button
			variant="outline"
			disabled={!ready}
			size="icon"
			onClick={() => update(dark ? 'light' : 'dark')}
			aria-label={dark ? m.theme_use_light() : m.theme_use_dark()}
		>
			{dark ? <Sun size={16} /> : <Moon size={16} />}
		</Button>
	);
}
export function ThemeSelect() {
	const { theme, ready, update } = useTheme();
	return (
		<NativeSelect
			disabled={!ready}
			aria-label={m.theme_preference_label()}
			value={theme}
			onChange={(event) => update(event.target.value as Theme)}
		>
			<option value="system">{m.theme_system()}</option>
			<option value="light">{m.theme_light()}</option>
			<option value="dark">{m.theme_dark()}</option>
		</NativeSelect>
	);
}
