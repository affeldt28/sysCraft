import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
export const Route = createFileRoute('/login')({ component: Login });
function Login() {
	const [error, setError] = useState('');
	const [hydrated, setHydrated] = useState(false);
	useEffect(() => setHydrated(true), []);
	const [busy, setBusy] = useState(false);
	return (
		<main className="auth-page">
			<div className="auth-toolbar">
				<BrandLogo presentation="auth" />
				<ThemeToggle />
			</div>
			<section className="auth-panel">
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
					<div className="form-field">
						<label htmlFor="email">Email</label>
						<input
							disabled={!hydrated}
							id="email"
							name="email"
							type="email"
							autoComplete="username"
							required
						/>
					</div>
					<div className="form-field">
						<label htmlFor="password">Password</label>
						<input
							disabled={!hydrated}
							id="password"
							name="password"
							type="password"
							autoComplete="current-password"
							required
						/>
					</div>
					{error && (
						<p role="alert" className="form-error">
							{error}
						</p>
					)}
					<Button type="submit" disabled={busy || !hydrated}>
						{busy ? 'Signing in…' : 'Sign in'}
					</Button>
				</form>
			</section>
		</main>
	);
}
