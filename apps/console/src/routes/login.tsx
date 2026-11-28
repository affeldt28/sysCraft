import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { FieldError, FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { authClient } from '@/lib/auth-client';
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
				<ThemeToggle />
			</div>
			<section className="rounded-lg border bg-card p-6">
				<h1 className="text-2xl font-semibold">Sign in to SysCraft</h1>
				<p className="text-muted-foreground my-4">Administrator access</p>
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
							if (result.error)
								setError(
									'Unable to sign in. Check your credentials or try again later.',
								);
							else window.location.assign('/');
						} catch {
							setError('Sign in is temporarily unavailable.');
						} finally {
							setBusy(false);
						}
					}}
				>
					<FieldGroup>
						<label htmlFor="email">Email</label>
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
						<label htmlFor="password">Password</label>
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
						{busy ? 'Signing in…' : 'Sign in'}
					</Button>
				</form>
			</section>
		</main>
	);
}
