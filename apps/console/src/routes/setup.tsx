import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { setupDevelopmentAdmin } from '@/lib/setup.functions';
export const Route = createFileRoute('/setup')({ component: Setup });
function Setup() {
	const [hydrated, setHydrated] = useState(false);
	useEffect(() => setHydrated(true), []);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	return (
		<main className="auth-page">
			<div className="auth-toolbar">
				<BrandLogo presentation="auth" />
				<ThemeToggle />
			</div>
			<section className="auth-panel">
				<h1 className="text-2xl font-semibold">Welcome to SysCraft</h1>
				<p className="text-muted-foreground my-4">
					Create your local administrator to get started. Your account and settings stay
					saved between restarts.
				</p>
				<form
					method="post"
					className="space-y-5"
					onSubmit={async (event) => {
						event.preventDefault();
						setBusy(true);
						setError('');
						const form = new FormData(event.currentTarget);
						const email = String(form.get('email'));
						const password = String(form.get('password'));
						try {
							const result = await setupDevelopmentAdmin({
								data: { name: String(form.get('name')), email, password },
							});
							if (result.error) {
								setError(result.error);
								return;
							}
							const login = await authClient.signIn.email({ email, password });
							window.location.assign(login.error ? '/login' : '/');
						} catch {
							setError(
								'Unable to complete setup. Try again or sign in if your account was already created.',
							);
						} finally {
							setBusy(false);
						}
					}}
				>
					<div className="form-field">
						<label htmlFor="name">Name</label>
						<input
							disabled={!hydrated}
							id="name"
							name="name"
							autoComplete="name"
							maxLength={100}
							required
						/>
					</div>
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
							autoComplete="new-password"
							minLength={12}
							maxLength={128}
							required
						/>
						<p>At least 12 characters</p>
					</div>
					{error && (
						<p role="alert" className="form-error">
							{error}
						</p>
					)}
					<Button type="submit" disabled={busy || !hydrated}>
						{busy ? 'Creating administrator…' : 'Create administrator'}
					</Button>
				</form>
			</section>
		</main>
	);
}
