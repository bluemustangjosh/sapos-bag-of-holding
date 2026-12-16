import { useRef, useState } from 'react';
import { Navigate, useOutletContext } from 'react-router';
import { getJson, patchJson } from '../api.js';

export default function AdminOwners() {
	const { user, authReady } = useOutletContext();
	const [search, setSearch] = useState('');
	const [accounts, setAccounts] = useState([]);
	const [hasSearched, setHasSearched] = useState(false);
	const [loading, setLoading] = useState(false);
	const [savingId, setSavingId] = useState(null);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const searchRequestId = useRef(0);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (!user) return <Navigate to="/login" replace />;
	if (user.role !== 'super_admin') return <Navigate to="/account" replace />;

	async function findAccounts(event) {
		event.preventDefault();
		const requestId = ++searchRequestId.current;
		setAccounts([]);
		setHasSearched(true);
		setLoading(true);
		setError('');
		setNotice('');
		try {
			const result = await getJson(`/api/super-admin/accounts?search=${encodeURIComponent(search)}`);
			if (requestId === searchRequestId.current) setAccounts(result.accounts);
		} catch (cause) {
			if (requestId === searchRequestId.current) setError(cause.message);
		} finally {
			if (requestId === searchRequestId.current) setLoading(false);
		}
	}

	function updateSearch(value) {
		searchRequestId.current += 1;
		setSearch(value);
		setAccounts([]);
		setHasSearched(false);
		setLoading(false);
		setError('');
	}

	async function changeOwnerRole(account) {
		const role = account.role === 'owner' ? 'regular' : 'owner';
		setSavingId(account.id);
		setError('');
		setNotice('');
		try {
			const result = await patchJson(`/api/super-admin/owners/${account.id}/role`, { role });
			setAccounts((current) => current.map((entry) => entry.id === account.id ? result.account : entry));
			setNotice(role === 'owner'
				? `${account.username} is now a Store Owner.`
				: `${account.username} is now Regular; Owner privileges were revoked.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSavingId(null);
		}
	}

	return (
		<section>
			<p className="eyebrow">SUPER ADMINISTRATION</p>
			<h1 className="page-title">Store Owner management</h1>
			<p>Owner privileges are managed only by a Super Administrator. Super Administrator privileges cannot be changed here.</p>
			{error && <div role="alert" className="alert alert-danger">{error}</div>}
			{notice && <div role="status" className="alert alert-success">{notice}</div>}
			<form className="form-inline mb-4" onSubmit={findAccounts}>
				<label className="sr-only" htmlFor="owner-account-search">Search accounts</label>
				<input id="owner-account-search" className="form-control mr-2 mb-2" value={search} onChange={(event) => updateSearch(event.target.value)} maxLength={80} placeholder="Username, name, or email" />
				<button className="btn btn-outline-primary mb-2" type="submit" disabled={loading}>{loading ? 'Searching…' : 'Search accounts'}</button>
			</form>
			{accounts.length > 0 && (
				<div className="table-responsive">
					<table className="table table-striped">
						<thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Action</th></tr></thead>
						<tbody>{accounts.map((account) => (
							<tr key={account.id}>
								<th scope="row">{account.username}</th>
								<td>{[account.firstName, account.lastName].filter(Boolean).join(' ') || 'Profile incomplete'}</td>
								<td>{account.role === 'super_admin' ? 'Super Administrator' : account.role === 'owner' ? 'Store Owner' : account.role.charAt(0).toUpperCase() + account.role.slice(1)}</td>
								<td>
									{account.role === 'owner' ? (
										<button type="button" className="btn btn-sm btn-outline-danger" onClick={() => changeOwnerRole(account)} disabled={savingId !== null}>
											{savingId === account.id ? 'Saving…' : 'Revoke Owner status'}
										</button>
									) : (
										<button type="button" className="btn btn-sm btn-outline-primary" onClick={() => changeOwnerRole(account)} disabled={savingId !== null}>
											{savingId === account.id ? 'Saving…' : 'Promote to Owner'}
										</button>
									)}
								</td>
							</tr>
						))}</tbody>
					</table>
				</div>
			)}
			{!loading && !hasSearched && accounts.length === 0 && <p className="state-message">Search for an eligible customer, Administrator, or Owner account.</p>}
			{hasSearched && !loading && !error && accounts.length === 0 && <p className="state-message">No eligible non-Super Administrator accounts matched this search.</p>}
		</section>
	);
}
