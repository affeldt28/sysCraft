import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { LanguageSelect } from '@/components/language-select';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { authClient } from '@/lib/auth-client';
import { m } from '@/paraglide/messages';
export const Route = createFileRoute('/login')({ component: Login });
function Login() {
	const [error, setError] = useState('');
	const [hydrated, setHydrated] = useState(false);
	useEffect(() => setHydrated(true), []);
	const [busy, setBusy] = useState(false);
	return (
		<main className="mx-auto w-full max-w-[460px] px-5 py-6 sm:px-6 sm:py-10 [&_h1]:text-2xl">
			<div className="mb-6 flex items-center justify-between gap-4 sm:mb-10">
				<BrandLogo presentation="auth" />
				<div className="flex items-center gap-2">
					<LanguageSelect />
					<ThemeToggle />
				</div>
			</div>
			<section className="rounded-lg border bg-card p-6">
				<h1 className="text-2xl font-semibold">{m.auth_title()}</h1>
				<p className="text-muted-foreground my-4">{m.auth_subtitle()}</p>
				<form
					method="post"
					className="space-y-5"
					onSubmit={async (event) => {
						event.preventDefault();
						setBusy(true);
						setError('');
						const form = new FormData(event.currentTarget);
						try {
							const result = await authClient.signIn.email({
								email: String(form.get('email')),
								password: String(form.get('password')),
							});
							if (result.error) setError(m.auth_error_credentials());
							else window.location.assign('/');
						} catch {
							setError(m.auth_error_unavailable());
						} finally {
							setBusy(false);
						}
					}}
				>
					<FieldGroup>
						<label htmlFor="email">{m.auth_email()}</label>
						<Input
							disabled={!hydrated}
							id="email"
							name="email"
							type="email"
							autoComplete="username"
							required
						/>
					</FieldGroup>
					<FieldGroup>
						<label htmlFor="password">{m.auth_password()}</label>
						<Input
							disabled={!hydrated}
							id="password"
							name="password"
							type="password"
							autoComplete="current-password"
							required
						/>
					</FieldGroup>
					{error && <FieldError>{error}</FieldError>}
					<Button type="submit" disabled={busy || !hydrated}>
						{busy ? m.auth_signing_in() : m.auth_sign_in()}
					</Button>
				</form>
			</section>
		</main>
	);
}
