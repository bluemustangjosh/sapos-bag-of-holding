import { useEffect, useState } from 'react';
import { Navigate, useOutletContext } from 'react-router';
import { getJson, patchJson } from '../api.js';

export default function AdminAccounts() {
	const { user, authReady, permissions = [], refreshPermissions } = useOutletContext();
	const [accounts, setAccounts] = useState([]);
	const [search, setSearch] = useState('');
	const [loading, setLoading] = useState(true);
	const [savingId, setSavingId] = useState(null);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const [permissionsChecked, setPermissionsChecked] = useState(false);
	const [permissionCheckError, setPermissionCheckError] = useState('');
	const canViewAccounts = user?.role === 'owner' || user?.role === 'super_admin'
		|| permissions.includes('customers.accounts.view');

	useEffect(() => {
		if (!authReady) return undefined;
		if (!user) {
			setPermissionsChecked(true);
			return undefined;
		}
		let active = true;
		setPermissionsChecked(false);
		setPermissionCheckError('');
		refreshPermissions()
			.catch((cause) => {
				if (active && cause.name !== 'AbortError') setPermissionCheckError(cause.message);
			})
			.finally(() => {
				if (active) setPermissionsChecked(true);
			});
		return () => {
			active = false;
		};
	}, [authReady, user?.id, refreshPermissions]);

	useEffect(() => {
		if (!authReady || !permissionsChecked || !canViewAccounts) return;
		const controller = new AbortController();
		getJson('/api/admin/accounts', controller.signal)
			.then((result) => setAccounts(result.accounts))
			.catch((cause) => {
				if (cause.name !== 'AbortError') setError(cause.message);
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [authReady, canViewAccounts, permissionsChecked]);

	if (!authReady || (user && !permissionsChecked)) return <p role="status" className="state-message">Checking account permissions…</p>;
	if (!user) return <Navigate to="/login" replace />;
	if (permissionCheckError) {
		return <div role="alert" className="alert alert-danger">{permissionCheckError}</div>;
	}
	const isOwner = user.role === 'owner' || user.role === 'super_admin';
	if (!canViewAccounts) return <Navigate to="/account" replace />;

	const canPromote = isOwner || permissions.includes('customers.players.promote');
	const canDemote = isOwner || permissions.includes('customers.players.demote');

	async function changeRole(account) {
		const role = account.role === 'regular' ? 'player' : 'regular';
		setSavingId(account.id);
		setError('');
		setNotice('');
		try {
			const result = await patchJson(`/api/admin/accounts/${account.id}/role`, { role });
			setAccounts((current) => current.map((entry) => entry.id === account.id ? result.account : entry));
			setNotice(`${result.account.username} is now a ${result.account.role === 'player' ? 'Player' : 'Regular'} account.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSavingId(null);
		}
	}

	async function findAccounts(event) {
		event.preventDefault();
		setLoading(true);
		setError('');
		try {
			const result = await getJson(`/api/admin/accounts?search=${encodeURIComponent(search)}`);
			setAccounts(result.accounts);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setLoading(false);
		}
	}

	return (
		<section>
			<p className="eyebrow">CUSTOMER MANAGEMENT</p>
			<h1 className="page-title">Customer accounts</h1>
			<p>Search by username, first name, last name, or email. Only role-appropriate account details are shown.</p>
			{error && <div role="alert" className="alert alert-danger">{error}</div>}
			{notice && <div role="status" className="alert alert-success">{notice}</div>}
			<form className="form-inline mb-4" onSubmit={findAccounts}>
				<label className="sr-only" htmlFor="customer-account-search">Search customer accounts</label>
				<input id="customer-account-search" className="form-control mr-2 mb-2" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={80} placeholder="Username, first name, last name, or email" />
				<button type="submit" className="btn btn-outline-primary mb-2" disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
			</form>
			{loading && <p role="status" className="state-message">Loading customer accounts…</p>}
			{!loading && !error && accounts.length === 0 && <p className="state-message">There are no manageable customer accounts yet.</p>}
			{!loading && accounts.length > 0 && (
				<div className="table-responsive">
					<table className="table table-striped">
						<thead>
							<tr><th scope="col">Username</th><th scope="col">Membership</th><th scope="col">Action</th></tr>
						</thead>
						<tbody>
							{accounts.map((account) => (
								<tr key={account.id}>
									<th scope="row">{account.username}</th>
									<td>{account.role === 'player' ? 'Player' : 'Regular'}</td>
									<td>
										{account.role === 'regular' && canPromote && (
										<button
											type="button"
											className="btn btn-sm btn-outline-primary"
											onClick={() => changeRole(account)}
											disabled={savingId !== null}
										>
											{savingId === account.id ? 'Saving…' : 'Promote to Player'}
										</button>
										)}
										{account.role === 'player' && canDemote && (
											<button
												type="button"
												className="btn btn-sm btn-outline-primary"
												onClick={() => changeRole(account)}
												disabled={savingId !== null}
											>
												{savingId === account.id ? 'Saving…' : 'Revoke Player status'}
											</button>
										)}
										{((account.role === 'regular' && !canPromote) || (account.role === 'player' && !canDemote)) && <span className="text-muted">No action permission</span>}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}
