import { useEffect, useState } from 'react';
import { Navigate, useOutletContext } from 'react-router';
import { getJson } from '../api.js';

const isManager = (user) => user?.role === 'owner' || user?.role === 'super_admin';

export default function AdminAuditLogs() {
	const { user, authReady } = useOutletContext();
	const [entries, setEntries] = useState([]);
	const [loading, setLoading] = useState(true);
	const [hasMore, setHasMore] = useState(false);
	const [error, setError] = useState('');

	useEffect(() => {
		if (!authReady || !isManager(user)) return;
		const controller = new AbortController();
		getJson('/api/admin/audit-logs?limit=50', controller.signal)
			.then((result) => {
				setEntries(result.entries);
				setHasMore(result.entries.length === 50);
			})
			.catch((cause) => {
				if (cause.name !== 'AbortError') setError(cause.message);
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [authReady, user]);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (!user) return <Navigate to="/login" replace />;
	if (!isManager(user)) return <Navigate to="/account" replace />;

	async function loadOlder() {
		const oldest = entries[entries.length - 1];
		if (!oldest) return;
		setLoading(true);
		setError('');
		try {
			const result = await getJson(`/api/admin/audit-logs?limit=50&before=${oldest.id}`);
			setEntries((current) => [...current, ...result.entries]);
			setHasMore(result.entries.length === 50);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setLoading(false);
		}
	}

	return (
		<section>
			<p className="eyebrow">ACCOUNTABILITY</p>
			<h1 className="page-title">Administrative audit log</h1>
			<p>Read-only history of role and permission changes. Trusted operator actions are separately attributed and are not assigned to a website account.</p>
			{error && <div role="alert" className="alert alert-danger">{error}</div>}
			{loading && entries.length === 0 && <p role="status" className="state-message">Loading audit records…</p>}
			{!loading && entries.length === 0 && !error && <p className="state-message">No administrative changes have been recorded.</p>}
			{entries.length > 0 && (
				<div className="table-responsive">
					<table className="table table-sm table-striped">
						<thead><tr><th>Time (UTC)</th><th>Actor</th><th>Action</th><th>Target account ID</th><th>Change</th></tr></thead>
						<tbody>{entries.map((entry) => (
							<tr key={entry.id}>
								<td>{entry.createdAt}</td>
								<td>{entry.actor.type === 'operator' ? `Trusted operator (${entry.actor.label})` : `${entry.actor.label} (website account)`}</td>
								<td>{entry.action}</td>
								<td>{entry.targetUserId ?? '—'}</td>
								<td><code>{JSON.stringify({ before: entry.before, after: entry.after })}</code></td>
							</tr>
						))}</tbody>
					</table>
				</div>
			)}
			{hasMore && <button type="button" className="btn btn-outline-primary" onClick={loadOlder} disabled={loading}>{loading ? 'Loading…' : 'Load older records'}</button>}
		</section>
	);
}
