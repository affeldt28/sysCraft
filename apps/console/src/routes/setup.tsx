import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { setupDevelopmentAdmin } from '@/lib/setup.functions';
export const Route = createFileRoute('/setup')({ component: Setup });
function Setup() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	return (
		<main className="mx-auto max-w-sm px-6 py-20">
			<h1 className="text-2xl font-semibold">Welcome to Ferrix</h1>
			<p className="text-muted-foreground my-4">
				Create your local administrator to get started. Your account and settings stay saved
				between restarts.
			</p>
			<form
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
					<input id="name" name="name" autoComplete="name" maxLength={100} required />
				</div>
				<div className="form-field">
					<label htmlFor="email">Email</label>
					<input id="email" name="email" type="email" autoComplete="username" required />
				</div>
				<div className="form-field">
					<label htmlFor="password">Password</label>
					<input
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
				<Button type="submit" disabled={busy}>
					{busy ? 'Creating administrator…' : 'Create administrator'}
				</Button>
			</form>
		</main>
	);
}
