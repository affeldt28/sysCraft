import { useEffect, useState } from 'react';
import { m } from '@/paraglide/messages';
import { getLocale, type Locale, setLocale } from '@/paraglide/runtime';
import { NativeSelect } from './ui/native-select';

export function LanguageSelect() {
	const [ready, setReady] = useState(false);
	const [locale, setCurrentLocale] = useState<Locale>(() => getLocale());

	useEffect(() => {
		setCurrentLocale(getLocale());
		setReady(true);
	}, []);

	return (
		<NativeSelect
			disabled={!ready}
			aria-label={m.lang_preference_label()}
			value={locale}
			onChange={(event) => {
				const next = event.target.value as Locale;
				setCurrentLocale(next);
				void setLocale(next);
			}}
		>
			<option value="en">{m.lang_english()}</option>
			<option value="de">{m.lang_german()}</option>
		</NativeSelect>
	);
}
