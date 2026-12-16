import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useOutletContext } from 'react-router';
import { patchJson, refreshCsrfToken } from '../api.js';

const emptyProfile = { username: '', firstName: '', lastName: '', email: '' };

export default function Account() {
	const { user, setUser, authReady, permissions = [] } = useOutletContext();
	const navigate = useNavigate();
	const [profile, setProfile] = useState(emptyProfile);
	const [currentPassword, setCurrentPassword] = useState('');
	const [profileError, setProfileError] = useState('');
	const [profileNotice, setProfileNotice] = useState('');
	const [passwordError, setPasswordError] = useState('');
	const [passwordNotice, setPasswordNotice] = useState('');
	const [savingProfile, setSavingProfile] = useState(false);
	const [savingPassword, setSavingPassword] = useState(false);

	useEffect(() => {
		if (!user) return;
		setProfile({
			username: user.username || '',
			firstName: user.firstName || '',
			lastName: user.lastName || '',
			email: user.email || '',
		});
	}, [user]);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (!user) return <Navigate to="/login" replace />;

	function updateField(event) {
		setProfile({ ...profile, [event.target.name]: event.target.value });
	}

	async function saveProfile(event) {
		event.preventDefault();
		setSavingProfile(true);
		setProfileError('');
		setProfileNotice('');
		try {
			const result = await patchJson('/api/account', { ...profile, currentPassword });
			setUser(result.user);
			setCurrentPassword('');
			setProfileNotice('Your profile has been updated.');
		} catch (error) {
			setProfileError(error.message);
		} finally {
			setSavingProfile(false);
		}
	}

	async function changePassword(event) {
		event.preventDefault();
		const form = event.currentTarget;
		setSavingPassword(true);
		setPasswordError('');
		setPasswordNotice('');
		try {
			await patchJson('/api/account/password', {
				currentPassword: form.elements.currentPassword.value,
				newPassword: form.elements.newPassword.value,
			});
			let notice = 'Password changed. Log in again with your new password.';
			try {
				await refreshCsrfToken();
			} catch {
				notice += ' If login fails, reload the page and try again.';
			}
			setUser(null);
			navigate('/login', {
				replace: true,
				state: { notice },
			});
		} catch (error) {
			setPasswordError(error.message);
			form.elements.newPassword.value = '';
		} finally {
			setSavingPassword(false);
		}
	}

	const sensitiveProfileChange = profile.username !== (user.username || '')
		|| profile.email !== (user.email || '');
	const roleLabels = {
		regular: 'Regular',
		player: 'Player',
		administrator: 'Administrator',
		owner: 'Store Owner',
		super_admin: 'Super Administrator',
	};

	return (
		<section className="row justify-content-center">
			<div className="col-lg-9">
				<p className="eyebrow">YOUR ACCOUNT</p>
				<h1 className="page-title">Personal account</h1>
				<p className="mb-4">Membership type: <strong>{roleLabels[user.role] || user.role}</strong></p>
				{!user.profileComplete && (
					<div role="status" className="alert alert-info">
						Complete your profile information below. Your existing account remains available while you do so.
					</div>
				)}
				<div className="row">
					<div className="col-md-7 mb-4">
						<h2 className="h4">Profile information</h2>
						{profileError && <div role="alert" className="alert alert-danger">{profileError}</div>}
						{profileNotice && <div role="status" className="alert alert-success">{profileNotice}</div>}
						<form className="filter-panel" onSubmit={saveProfile}>
							<div className="form-group">
								<label htmlFor="account-username">Username</label>
								<input id="account-username" className="form-control" name="username" value={profile.username} onChange={updateField} autoComplete="username" required minLength={3} maxLength={30} pattern="[A-Za-z0-9_.]+" disabled={savingProfile} />
							</div>
							<div className="form-group">
								<label htmlFor="account-first-name">First name</label>
								<input id="account-first-name" className="form-control" name="firstName" value={profile.firstName} onChange={updateField} autoComplete="given-name" required maxLength={80} disabled={savingProfile} />
							</div>
							<div className="form-group">
								<label htmlFor="account-last-name">Last name</label>
								<input id="account-last-name" className="form-control" name="lastName" value={profile.lastName} onChange={updateField} autoComplete="family-name" required maxLength={80} disabled={savingProfile} />
							</div>
							<div className="form-group">
								<label htmlFor="account-email">Email address</label>
								<input id="account-email" className="form-control" name="email" type="email" value={profile.email} onChange={updateField} autoComplete="email" required maxLength={254} disabled={savingProfile} />
							</div>
							{(sensitiveProfileChange || !user.profileComplete) && (
								<div className="form-group">
									<label htmlFor="account-current-password">
										Current password {sensitiveProfileChange ? '(required for username or email changes)' : '(only needed when changing username or email)'}
									</label>
									<input id="account-current-password" className="form-control" name="currentPassword" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required={sensitiveProfileChange} disabled={savingProfile} />
								</div>
							)}
							<button type="submit" className="btn btn-primary" disabled={savingProfile}>
								{savingProfile ? 'Saving…' : 'Save profile'}
							</button>
						</form>
					</div>
					<div className="col-md-5 mb-4">
						<h2 className="h4">Change password</h2>
						{passwordError && <div role="alert" className="alert alert-danger">{passwordError}</div>}
						{passwordNotice && <div role="status" className="alert alert-success">{passwordNotice}</div>}
						<form className="filter-panel" onSubmit={changePassword}>
							<div className="form-group">
								<label htmlFor="password-current">Current password</label>
								<input id="password-current" className="form-control" name="currentPassword" type="password" autoComplete="current-password" required disabled={savingPassword} />
							</div>
							<div className="form-group">
								<label htmlFor="password-new">New password</label>
								<input id="password-new" className="form-control" name="newPassword" type="password" autoComplete="new-password" required minLength={15} disabled={savingPassword} />
								<small className="form-text text-muted">Use 15–128 characters; spaces and special characters are allowed.</small>
							</div>
							<button type="submit" className="btn btn-outline-primary" disabled={savingPassword}>
								{savingPassword ? 'Changing…' : 'Change password'}
							</button>
						</form>
						{permissions.includes('customers.accounts.view') && <p className="mt-3"><Link to="/admin/accounts">Manage customer accounts</Link></p>}
						{(user.role === 'owner' || user.role === 'super_admin') && <p className="mt-3"><Link to="/admin/employees">Manage employees</Link></p>}
					</div>
				</div>
			</div>
		</section>
	);
}
