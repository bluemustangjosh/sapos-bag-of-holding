import { useState } from 'react';
import { Link, Navigate, useNavigate, useOutletContext } from 'react-router';
import { postJson } from '../api.js';

export default function Register() {
	const { user, authReady } = useOutletContext();
	const navigate = useNavigate();
	const [error, setError] = useState('');
	const [sending, setSending] = useState(false);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (user) return <Navigate to="/account" replace />;

	async function submit(event) {
		event.preventDefault();
		const form = event.currentTarget;
		setSending(true);
		setError('');
		try {
			await postJson('/api/auth/register', {
				username: form.elements.username.value,
				firstName: form.elements.firstName.value,
				lastName: form.elements.lastName.value,
				email: form.elements.email.value,
				password: form.elements.password.value,
			});
			navigate('/login', {
				replace: true,
				state: { notice: 'Account created. Log in to continue.' },
			});
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSending(false);
		}
	}

	return (
		<section className="row justify-content-center">
			<div className="col-md-9 col-lg-7">
				<p className="eyebrow">JOIN THE COMMUNITY</p>
				<h1 className="page-title">Create an account</h1>
				<p>Your account will start as a Regular membership.</p>
				{error && <div role="alert" className="alert alert-danger">{error}</div>}
				<form className="filter-panel" onSubmit={submit}>
					<div className="form-group">
						<label htmlFor="register-username">Username</label>
						<input id="register-username" className="form-control" name="username" autoComplete="username" required minLength={3} maxLength={30} pattern="[A-Za-z0-9_.]+" title="Use 3–30 ASCII letters, numbers, underscores, or periods." disabled={sending} />
					</div>
					<div className="form-group">
						<label htmlFor="register-first-name">First name</label>
						<input id="register-first-name" className="form-control" name="firstName" autoComplete="given-name" required maxLength={80} disabled={sending} />
					</div>
					<div className="form-group">
						<label htmlFor="register-last-name">Last name</label>
						<input id="register-last-name" className="form-control" name="lastName" autoComplete="family-name" required maxLength={80} disabled={sending} />
					</div>
					<div className="form-group">
						<label htmlFor="register-email">Email address</label>
						<input id="register-email" className="form-control" name="email" type="email" autoComplete="email" required maxLength={254} disabled={sending} />
					</div>
					<div className="form-group">
						<label htmlFor="register-password">Password</label>
						<input id="register-password" className="form-control" name="password" type="password" autoComplete="new-password" required minLength={15} disabled={sending} />
						<small className="form-text text-muted">Use 15–128 characters. Spaces and special characters are allowed.</small>
					</div>
					<button type="submit" className="btn btn-primary" disabled={sending}>
						{sending ? 'Creating account…' : 'Create account'}
					</button>
				</form>
				<p className="mt-3">Already have an account? <Link to="/login">Log in</Link></p>
			</div>
		</section>
	);
}
