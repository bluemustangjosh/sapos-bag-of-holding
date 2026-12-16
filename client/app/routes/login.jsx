import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useOutletContext } from 'react-router';
import { postJson } from '../api.js';

function accountDestination(user, permissions) {
	if (user.role === 'owner' || user.role === 'super_admin') return '/admin/employees';
	if (permissions.includes('customers.accounts.view')) return '/admin/accounts';
	return '/account';
}

export default function Login() {
	const { user, setUser, permissions = [], authReady, refreshPermissions } = useOutletContext();
	const location = useLocation();
	const navigate = useNavigate();
	const [error, setError] = useState('');
	const [sending, setSending] = useState(false);
	const returnTo = location.state?.returnTo === '/checkout' ? '/checkout' : null;

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (user) return <Navigate to={returnTo || accountDestination(user, permissions)} replace />;

	async function submit(event) {
		event.preventDefault();
		const form = event.currentTarget;
		setSending(true);
		setError('');
		try {
			const result = await postJson('/api/auth/login', {
				username: form.elements.username.value,
				password: form.elements.password.value,
			});
			const currentPermissions = await refreshPermissions();
			setUser(result.user);
			navigate(returnTo || accountDestination(result.user, currentPermissions), { replace: true });
		} catch (cause) {
			setError(cause.message);
			form.elements.password.value = '';
		} finally {
			setSending(false);
		}
	}

	return (
		<section className="row justify-content-center">
			<div className="col-md-7 col-lg-5">
				<p className="eyebrow">WELCOME BACK</p>
				<h1 className="page-title">Log in</h1>
				{location.state?.notice && <div role="status" className="alert alert-success">{location.state.notice}</div>}
				{error && <div role="alert" className="alert alert-danger">{error}</div>}
				<form className="filter-panel" onSubmit={submit}>
					<div className="form-group">
						<label htmlFor="login-username">Username</label>
						<input id="login-username" className="form-control" name="username" autoComplete="username" required maxLength={30} disabled={sending} />
					</div>
					<div className="form-group">
						<label htmlFor="login-password">Password</label>
						<input id="login-password" className="form-control" name="password" type="password" autoComplete="current-password" required disabled={sending} />
					</div>
					<button type="submit" className="btn btn-primary" disabled={sending}>
						{sending ? 'Logging in…' : 'Log in'}
					</button>
				</form>
				<p className="mt-3">New here? <Link to="/register">Create an account</Link></p>
			</div>
		</section>
	);
}
