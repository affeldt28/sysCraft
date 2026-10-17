import { useEffect, useState } from 'react';
import { Moon, Sun } from '@/components/ui/icons';
import { Button } from './ui/button';

export function ThemeToggle() {
	const [dark, setDark] = useState(false);
	useEffect(() => {
		const sync = () => setDark(document.documentElement.classList.contains('dark'));
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class'],
		});
		return () => observer.disconnect();
	}, []);
	function toggle() {
		const next = !dark;
		setDark(next);
		document.documentElement.classList.toggle('dark', next);
		try {
			localStorage.setItem('ferrix-theme', next ? 'dark' : 'light');
		} catch {
			/* Storage is optional. */
		}
	}
	return (
		<Button
			variant="outline"
			size="icon"
			onClick={toggle}
			aria-label={dark ? 'Use light theme' : 'Use dark theme'}
		>
			{dark ? <Sun size={16} /> : <Moon size={16} />}
		</Button>
	);
}
