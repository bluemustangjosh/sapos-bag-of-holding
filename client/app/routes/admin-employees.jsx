import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useOutletContext } from 'react-router';
import { getJson, patchJson, putJson } from '../api.js';

const isManager = (user) => user?.role === 'owner' || user?.role === 'super_admin';

export default function AdminEmployees() {
	const { user, authReady } = useOutletContext();
	const [employees, setEmployees] = useState([]);
	const [permissions, setPermissions] = useState([]);
	const [selectedId, setSelectedId] = useState(null);
	const [selectedPermissionKeys, setSelectedPermissionKeys] = useState([]);
	const [search, setSearch] = useState('');
	const [customers, setCustomers] = useState([]);
	const [hasSearched, setHasSearched] = useState(false);
	const [loading, setLoading] = useState(true);
	const [searching, setSearching] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const searchRequestId = useRef(0);

	const selectedEmployee = employees.find((employee) => employee.id === selectedId) ?? null;
	const employeePermissions = useMemo(
		() => permissions.filter((permission) => permission.category !== 'super_admin'),
		[permissions],
	);

	useEffect(() => {
		if (!authReady || !isManager(user)) return;
		const controller = new AbortController();
		Promise.all([
			getJson('/api/admin/permissions', controller.signal),
			getJson('/api/admin/employees', controller.signal),
		]).then(([catalog, employeeResult]) => {
			setPermissions(catalog.permissions);
			setEmployees(employeeResult.employees);
		}).catch((cause) => {
			if (cause.name !== 'AbortError') setError(cause.message);
		}).finally(() => {
			if (!controller.signal.aborted) setLoading(false);
		});
		return () => controller.abort();
	}, [authReady, user]);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;
	if (!user) return <Navigate to="/login" replace />;
	if (!isManager(user)) return <Navigate to="/account" replace />;

	async function findCustomers(event) {
		event.preventDefault();
		const requestId = ++searchRequestId.current;
		setCustomers([]);
		setHasSearched(true);
		setSearching(true);
		setError('');
		setNotice('');
		try {
			const result = await getJson(`/api/admin/accounts?search=${encodeURIComponent(search)}`);
			if (requestId === searchRequestId.current) setCustomers(result.accounts);
		} catch (cause) {
			if (requestId === searchRequestId.current) setError(cause.message);
		} finally {
			if (requestId === searchRequestId.current) setSearching(false);
		}
	}

	function updateSearch(value) {
		searchRequestId.current += 1;
		setSearch(value);
		setCustomers([]);
		setHasSearched(false);
		setSearching(false);
		setError('');
	}

	async function promoteCustomer(customer) {
		setSaving(true);
		setError('');
		setNotice('');
		try {
			await patchJson(`/api/admin/accounts/${customer.id}/role`, { role: 'administrator' });
			setCustomers((current) => current.filter((entry) => entry.id !== customer.id));
			const result = await getJson('/api/admin/employees');
			setEmployees(result.employees);
			setNotice(`${customer.username} is now an Administrator with no permissions assigned.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSaving(false);
		}
	}

	function selectEmployee(employee) {
		setSelectedId(employee.id);
		setSelectedPermissionKeys(employee.permissions);
		setNotice('');
	}

	function togglePermission(key) {
		setSelectedPermissionKeys((current) => current.includes(key)
			? current.filter((permission) => permission !== key)
			: [...current, key]);
	}

	async function savePermissions() {
		if (!selectedEmployee) return;
		setSaving(true);
		setError('');
		setNotice('');
		try {
			const result = await putJson(`/api/admin/employees/${selectedEmployee.id}/permissions`, {
				permissions: employeePermissions.map(({ key }) => ({
					key,
					allowed: selectedPermissionKeys.includes(key),
				})),
			});
			setEmployees((current) => current.map((employee) => employee.id === result.employee.id ? result.employee : employee));
			setSelectedPermissionKeys(result.employee.permissions);
			setNotice(`Permissions saved for ${result.employee.username}.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSaving(false);
		}
	}

	async function demoteEmployee(employee) {
		setSaving(true);
		setError('');
		setNotice('');
		try {
			await patchJson(`/api/admin/accounts/${employee.id}/role`, { role: 'regular' });
			setEmployees((current) => current.filter((entry) => entry.id !== employee.id));
			if (selectedId === employee.id) {
				setSelectedId(null);
				setSelectedPermissionKeys([]);
			}
			setNotice(`${employee.username} was demoted to Regular; all employee permissions were removed.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSaving(false);
		}
	}

	return (
		<section>
			<p className="eyebrow">MANAGEMENT</p>
			<h1 className="page-title">Employee management</h1>
			<p>Promoted employees start with no permissions. Permission assignments belong to each individual Administrator.</p>
			{error && <div role="alert" className="alert alert-danger">{error}</div>}
			{notice && <div role="status" className="alert alert-success">{notice}</div>}

			<div className="row">
				<div className="col-lg-5 mb-4">
					<h2 className="h4">Find a customer</h2>
					<form className="form-inline mb-3" onSubmit={findCustomers}>
						<label className="sr-only" htmlFor="employee-customer-search">Search customers</label>
						<input id="employee-customer-search" className="form-control mr-2 mb-2" value={search} onChange={(event) => updateSearch(event.target.value)} maxLength={80} placeholder="Username, name, or email" />
						<button className="btn btn-outline-primary mb-2" type="submit" disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
					</form>
					{searching && <p role="status" className="state-message">Searching customer accounts…</p>}
					{!searching && customers.length > 0 && (
						<div className="table-responsive">
							<table className="table table-sm table-striped">
								<thead><tr><th>Customer</th><th>Role</th><th>Action</th></tr></thead>
								<tbody>{customers.map((customer) => (
									<tr key={customer.id}>
										<th scope="row">{customer.username}</th>
										<td>{customer.role === 'player' ? 'Player' : 'Regular'}</td>
										<td><button type="button" className="btn btn-sm btn-outline-primary" disabled={saving} onClick={() => promoteCustomer(customer)}>Promote to Administrator</button></td>
									</tr>
								))}</tbody>
							</table>
						</div>
					)}
					{hasSearched && !searching && !error && customers.length === 0 && <p className="text-muted">No eligible Regular or Player customer accounts matched this search.</p>}
				</div>

				<div className="col-lg-7 mb-4">
					<h2 className="h4">Administrators</h2>
					{loading && <p role="status" className="state-message">Loading employees…</p>}
					{!loading && employees.length === 0 && <p className="state-message">There are no Administrator employees yet.</p>}
					{employees.length > 0 && (
						<div className="table-responsive">
							<table className="table table-sm table-striped">
								<thead><tr><th>Employee</th><th>Assigned permissions</th><th>Action</th></tr></thead>
								<tbody>{employees.map((employee) => (
									<tr key={employee.id}>
										<th scope="row">{employee.username}</th>
										<td>{employee.permissions.length}</td>
										<td>
											<button type="button" className="btn btn-sm btn-outline-secondary mr-2" onClick={() => selectEmployee(employee)}>Permissions</button>
											<button type="button" className="btn btn-sm btn-outline-danger" disabled={saving} onClick={() => demoteEmployee(employee)}>Demote to Regular</button>
										</td>
									</tr>
								))}</tbody>
							</table>
						</div>
					)}
				</div>
			</div>

			{selectedEmployee && (
				<section className="filter-panel" aria-labelledby="employee-permissions-title">
					<h2 id="employee-permissions-title" className="h4">Permissions for {selectedEmployee.username}</h2>
					<p>Yes grants this individual permission; No denies it. Future-feature permissions do not enable unfinished business operations.</p>
					{employeePermissions.map((permission) => (
						<div className="custom-control custom-checkbox mb-2" key={permission.key}>
							<input
								className="custom-control-input"
								type="checkbox"
								id={`permission-${permission.key}`}
								checked={selectedPermissionKeys.includes(permission.key)}
								onChange={() => togglePermission(permission.key)}
								disabled={saving}
							/>
							<label className="custom-control-label" htmlFor={`permission-${permission.key}`}>
								{permission.description} — {selectedPermissionKeys.includes(permission.key) ? 'Yes' : 'No'}
								{!permission.implemented && <span className="text-muted"> (future feature; no associated business operation yet)</span>}
							</label>
						</div>
					))}
					<button type="button" className="btn btn-primary mt-3" onClick={savePermissions} disabled={saving}>
						{saving ? 'Saving…' : 'Save permissions'}
					</button>
				</section>
			)}
		</section>
	);
}
