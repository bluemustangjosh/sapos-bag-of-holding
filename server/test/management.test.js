import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { createApp } from '../index.js';
import { migrate, openDatabase } from '../migrate.js';
import {
	changeManagedRole,
	changeOwnerRole,
	getEffectivePermissionKeys,
	permissionDefinitions,
	hasPermission,
	promoteSuperAdministrator,
	provisionAdministrator,
	recoverSuperAdministrator,
	updateEmployeePermissions,
} from '../user.js';

const sessionSecret = randomBytes(32).toString('base64url');
const clientOrigin = 'http://localhost:8080';
const servers = [];
const databases = [];

async function startServer() {
	const db = openDatabase(':memory:');
	databases.push(db);
	await migrate(db);
	const app = createApp(db, { sessionSecret, clientOrigin });
	const server = app.listen(0, '127.0.0.1');
	servers.push(server);
	await new Promise((resolve, reject) => {
		server.once('listening', resolve);
		server.once('error', reject);
	});
	return { db, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function createClient(baseUrl) {
	let cookie = '';
	let csrfToken = '';
	return {
		async request(path, { method = 'GET', body, csrf = true } = {}) {
			const headers = { Origin: clientOrigin };
			if (cookie) headers.Cookie = cookie;
			if (body !== undefined) headers['Content-Type'] = 'application/json';
			if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['X-CSRF-Token'] = csrfToken;
			const response = await fetch(`${baseUrl}${path}`, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const setCookie = response.headers.get('set-cookie');
			if (setCookie) cookie = setCookie.split(';', 1)[0];
			const data = await response.json();
			if (data.csrfToken) csrfToken = data.csrfToken;
			return { response, data };
		},
		async initializeCsrf() {
			return this.request('/api/auth/csrf');
		},
	};
}

function credentials(username) {
	return {
		username,
		firstName: 'Test',
		lastName: 'Account',
		email: `${username.replaceAll('.', '')}@example.test`,
		password: 'isolated test account password!',
	};
}

async function register(client, username) {
	await client.initializeCsrf();
	const result = await client.request('/api/auth/register', {
		method: 'POST',
		body: credentials(username),
	});
	assert.equal(result.response.status, 201);
	return result.data.user;
}

async function login(client, username) {
	await client.initializeCsrf();
	const result = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username, password: credentials(username).password },
	});
	assert.equal(result.response.status, 200);
	return result.data.user;
}

async function createSuperAdministrator(db) {
	const result = await provisionAdministrator(db, credentials('bluemustangjosh'));
	assert.equal(result.status, 201);
	assert.equal(promoteSuperAdministrator(db, 'bluemustangjosh', 'bluemustangjosh').status, 200);
	return result.account;
}

after(async () => {
	for (const server of servers) {
		await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	}
	for (const db of databases) {
		if (db.open) db.close();
	}
});

test('all five roles, Owner inheritance, Super Administrator inheritance, and Owner-management boundaries', async () => {
	const { db, baseUrl } = await startServer();
	const superAdmin = await createSuperAdministrator(db);
	assert.equal(promoteSuperAdministrator(db, 'other.account', 'other.account').status, 404);
	assert.equal(promoteSuperAdministrator(db, 'bluemustangjosh', 'incorrect-confirmation').status, 422);
	const visitor = createClient(baseUrl);
	await visitor.initializeCsrf();
	const registered = await register(visitor, 'owner.target');
	assert.equal(registered.role, 'regular');

	const ownerUpdate = changeOwnerRole(db, registered.id, 'owner', superAdmin.id);
	assert.equal(ownerUpdate.status, 200);
	assert.equal(ownerUpdate.account.role, 'owner');
	const owner = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(registered.id);
	const ownerPermissions = getEffectivePermissionKeys(db, owner);
	const superPermissions = getEffectivePermissionKeys(db, db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(superAdmin.id));
	assert.equal(ownerPermissions.length, permissionDefinitions.filter(({ category }) => category !== 'super_admin').length);
	assert.equal(superPermissions.length, permissionDefinitions.length);
	assert.deepEqual(superPermissions.filter((permission) => ownerPermissions.includes(permission)), ownerPermissions);
	assert.equal(hasPermission(db, owner, 'inventory.products.add'), true);
	assert.equal(hasPermission(db, owner, 'owners.manage'), false);
	assert.equal(hasPermission(db, { id: superAdmin.id, role: 'super_admin' }, 'owners.manage'), true);
	assert.deepEqual(db.prepare('SELECT permission_key FROM user_permissions WHERE user_id = ?').all(owner.id), []);
	assert.throws(() => db.prepare("UPDATE users SET role = 'unexpected' WHERE id = ?").run(owner.id), /CHECK constraint failed/);
	const transactionalTarget = await register(visitor, 'rollback.target');
	db.exec(`CREATE TEMP TRIGGER fail_audit_insert BEFORE INSERT ON audit_logs
		BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`);
	assert.throws(() => changeManagedRole(db, transactionalTarget.id, 'player', owner.id), /forced audit failure/);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(transactionalTarget.id).role, 'regular');
	db.exec('DROP TRIGGER fail_audit_insert');

	const regular = await register(visitor, 'regular.customer');
	const ownerCannotPromoteOwner = changeOwnerRole(db, regular.id, 'owner', owner.id);
	assert.equal(ownerCannotPromoteOwner.status, 403);
	const superPromotesOwner = changeOwnerRole(db, regular.id, 'owner', superAdmin.id);
	assert.equal(superPromotesOwner.status, 200);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(regular.id).role, 'owner');
	const revokedOwner = await register(visitor, 'owner.revoked');
	assert.equal(changeOwnerRole(db, revokedOwner.id, 'owner', superAdmin.id).status, 200);
	assert.equal(changeOwnerRole(db, revokedOwner.id, 'regular', superAdmin.id).status, 200);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(revokedOwner.id).role, 'regular');
	assert.equal(changeOwnerRole(db, superAdmin.id, 'regular', superAdmin.id).status, 403);

	const existingAdministrator = await register(visitor, 'employee.owner');
	assert.equal(changeManagedRole(db, existingAdministrator.id, 'administrator', superAdmin.id).status, 200);
	assert.equal(updateEmployeePermissions(db, existingAdministrator.id, [
		{ key: 'customers.accounts.view', allowed: true },
	], owner.id).status, 200);
	assert.equal(changeOwnerRole(db, existingAdministrator.id, 'owner', superAdmin.id).status, 200);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(existingAdministrator.id).role, 'owner');
	assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions WHERE user_id = ?')
		.get(existingAdministrator.id).count, 0);
	const administratorToOwnerAudit = db.prepare(`SELECT before_json, after_json FROM audit_logs
		WHERE target_user_id = ? AND action = 'account.owner.promoted'`).get(existingAdministrator.id);
	assert.deepEqual(JSON.parse(administratorToOwnerAudit.before_json), {
		role: 'administrator',
		permissions: ['customers.accounts.view'],
	});
	assert.deepEqual(JSON.parse(administratorToOwnerAudit.after_json), { role: 'owner', permissions: [] });

	const ownerClient = createClient(baseUrl);
	await login(ownerClient, 'owner.target');
	const ownerCustomerSearch = await ownerClient.request('/api/admin/accounts?search=bluemustangjosh');
	assert.equal(ownerCustomerSearch.response.status, 200);
	assert.deepEqual(ownerCustomerSearch.data.accounts, []);
	const ownerSuperAdminSearch = await ownerClient.request('/api/super-admin/accounts?search=bluemustangjosh');
	assert.equal(ownerSuperAdminSearch.response.status, 403);
	assert.equal(JSON.stringify(ownerSuperAdminSearch.data).includes('bluemustangjosh'), false);
	const protectedOwnerRoute = await ownerClient.request(`/api/super-admin/owners/${superAdmin.id}/role`, {
		method: 'PATCH',
		body: { role: 'regular' },
	});
	assert.equal(protectedOwnerRoute.response.status, 403);

	const superClient = createClient(baseUrl);
	await login(superClient, 'bluemustangjosh');
	const superAdminSelfSearch = await superClient.request('/api/super-admin/accounts?search=bluemustangjosh');
	assert.equal(superAdminSelfSearch.response.status, 200);
	assert.deepEqual(superAdminSelfSearch.data.accounts, []);
	const ownerList = await superClient.request('/api/super-admin/accounts?search=regular.customer');
	assert.equal(ownerList.response.status, 200);
	assert.equal(ownerList.data.accounts[0].role, 'owner');
	assert.equal(Object.hasOwn(ownerList.data.accounts[0], 'email'), false);
	const superRoleAttempt = await superClient.request(`/api/super-admin/owners/${superAdmin.id}/role`, {
		method: 'PATCH',
		body: { role: 'super_admin' },
	});
	assert.equal(superRoleAttempt.response.status, 422);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(superAdmin.id).role, 'super_admin');

	const logs = db.prepare('SELECT actor_type, actor_user_id, actor_label, target_user_id, action FROM audit_logs ORDER BY id').all();
	assert.deepEqual(logs.map(({ actor_type, actor_user_id, target_user_id, action }) => ({ actor_type, actor_user_id, target_user_id, action })), [
		{ actor_type: 'operator', actor_user_id: null, target_user_id: superAdmin.id, action: 'account.administrator.provisioned' },
		{ actor_type: 'operator', actor_user_id: null, target_user_id: superAdmin.id, action: 'account.super_admin.promoted' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: registered.id, action: 'account.owner.promoted' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: regular.id, action: 'account.owner.promoted' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: revokedOwner.id, action: 'account.owner.promoted' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: revokedOwner.id, action: 'account.owner.revoked' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: existingAdministrator.id, action: 'account.role.changed' },
		{ actor_type: 'user', actor_user_id: owner.id, target_user_id: existingAdministrator.id, action: 'employee.permissions.changed' },
		{ actor_type: 'user', actor_user_id: superAdmin.id, target_user_id: existingAdministrator.id, action: 'account.owner.promoted' },
	]);
	assert.equal(logs[0].actor_label, 'trusted operator: provision-administrator');
	assert.equal(logs[1].actor_label, 'trusted operator: promote-super-admin');
	assert.throws(() => db.prepare('UPDATE audit_logs SET action = ? WHERE id = 1').run('forged'), /Audit records are immutable/);
	assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = 1').run(), /Audit records are immutable/);
});

test('trusted promotion gives Regular and Administrator accounts equivalent Super Administrator privileges', async () => {
	const { db, baseUrl } = await startServer();
	const originalSuperAdmin = await createSuperAdministrator(db);
	const client = createClient(baseUrl);
	const regular = await register(client, 'second.operator');
	const regularBefore = db.prepare(`SELECT id, username, first_name, last_name, email, password_hash, session_version
		FROM users WHERE id = ?`).get(regular.id);
	const regularSession = createClient(baseUrl);
	await login(regularSession, regular.username);
	const promotedRegular = promoteSuperAdministrator(db, regular.username, regular.username);
	assert.equal(promotedRegular.status, 200);
	assert.equal((await regularSession.request('/api/account')).response.status, 401);
	const regularAfter = db.prepare(`SELECT id, username, first_name, last_name, email, password_hash, session_version, role
		FROM users WHERE id = ?`).get(regular.id);
	assert.deepEqual(
		{ ...regularAfter, session_version: regularBefore.session_version },
		{ ...regularBefore, role: 'super_admin' },
	);

	const administrator = await register(client, 'third.operator');
	assert.equal(changeManagedRole(db, administrator.id, 'administrator', originalSuperAdmin.id).status, 200);
	assert.equal(updateEmployeePermissions(db, administrator.id, [
		{ key: 'customers.accounts.view', allowed: true },
	], originalSuperAdmin.id).status, 200);
	const administratorBefore = db.prepare(`SELECT id, username, first_name, last_name, email, password_hash, session_version
		FROM users WHERE id = ?`).get(administrator.id);
	const administratorSession = createClient(baseUrl);
	await login(administratorSession, administrator.username);
	assert.equal(promoteSuperAdministrator(db, administrator.username, administrator.username).status, 200);
	assert.equal((await administratorSession.request('/api/account')).response.status, 401);
	const administratorAfter = db.prepare(`SELECT id, username, first_name, last_name, email, password_hash, session_version, role
		FROM users WHERE id = ?`).get(administrator.id);
	assert.deepEqual(
		{ ...administratorAfter, session_version: administratorBefore.session_version },
		{ ...administratorBefore, role: 'super_admin' },
	);
	const permissions = [regular.id, administrator.id].map((id) => getEffectivePermissionKeys(db,
		db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id)));
	assert.deepEqual(permissions[0], permissions[1]);
	assert.deepEqual(permissions[0], getEffectivePermissionKeys(db,
		db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(originalSuperAdmin.id)));
	const ownerAccount = await register(client, 'trusted.owner');
	assert.equal(changeOwnerRole(db, ownerAccount.id, 'owner', originalSuperAdmin.id).status, 200);
	const ownerClient = createClient(baseUrl);
	await login(ownerClient, ownerAccount.username);
	const ownerAttempt = await ownerClient.request(`/api/admin/accounts/${regular.id}/role`, {
		method: 'PATCH', body: { role: 'regular' },
	});
	assert.equal(ownerAttempt.response.status, 403);
	const employeeAccount = await register(client, 'trusted.employee');
	assert.equal(changeManagedRole(db, employeeAccount.id, 'administrator', originalSuperAdmin.id).status, 200);
	const employeeClient = createClient(baseUrl);
	await login(employeeClient, employeeAccount.username);
	const employeeAttempt = await employeeClient.request(`/api/admin/accounts/${administrator.id}/role`, {
		method: 'PATCH', body: { role: 'regular' },
	});
	assert.equal(employeeAttempt.response.status, 403);
	assert.equal(promoteSuperAdministrator(db, originalSuperAdmin.username, originalSuperAdmin.username).status, 422);
	assert.equal(promoteSuperAdministrator(db, administrator.username, 'incorrect-confirmation').status, 422);
	const audits = db.prepare(`SELECT actor_type, target_user_id, action, before_json, after_json FROM audit_logs
		WHERE action = 'account.super_admin.promoted' AND target_user_id IN (?, ?) ORDER BY id`).all(regular.id, administrator.id);
	assert.equal(audits.length, 2);
	assert.deepEqual(audits.map(({ actor_type, target_user_id }) => ({ actor_type, target_user_id })), [
		{ actor_type: 'operator', target_user_id: regular.id },
		{ actor_type: 'operator', target_user_id: administrator.id },
	]);
	assert.deepEqual(JSON.parse(audits[0].before_json), { role: 'regular', permissions: [] });
	assert.deepEqual(JSON.parse(audits[1].before_json), {
		role: 'administrator',
		permissions: ['customers.accounts.view'],
	});
	assert.deepEqual(JSON.parse(audits[0].after_json), { role: 'super_admin', permissions: [] });
	const recoverySession = createClient(baseUrl);
	await login(recoverySession, regular.username);
	assert.equal((await recoverSuperAdministrator(db, regular.username, 'recovered operator password for isolated test!')).status, 200);
	assert.equal((await recoverySession.request('/api/account')).response.status, 401);
	assert.equal(db.prepare(`SELECT count(*) AS count FROM audit_logs
		WHERE action = 'account.super_admin.password.recovered' AND target_user_id = ? AND actor_type = 'operator'`)
		.get(regular.id).count, 1);
});

test('employee permissions are individual, immediate, transactional, and removed on demotion', async () => {
	const { db, baseUrl } = await startServer();
	const superAdmin = await createSuperAdministrator(db);
	const ownerRecord = await register(createClient(baseUrl), 'store.owner');
	assert.equal(changeOwnerRole(db, ownerRecord.id, 'owner', superAdmin.id).status, 200);

	const ownerClient = createClient(baseUrl);
	await login(ownerClient, 'store.owner');
	const firstCustomer = await register(createClient(baseUrl), 'employee.first');
	const secondCustomer = await register(createClient(baseUrl), 'employee.second');
	const targetOne = await register(createClient(baseUrl), 'customer.one');
	const targetTwo = await register(createClient(baseUrl), 'customer.two');

	const missingCsrf = await ownerClient.request(`/api/admin/accounts/${firstCustomer.id}/role`, {
		method: 'PATCH',
		body: { role: 'administrator' },
		csrf: false,
	});
	assert.equal(missingCsrf.response.status, 403);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(firstCustomer.id).role, 'regular');
	const firstPromotion = await ownerClient.request(`/api/admin/accounts/${firstCustomer.id}/role`, {
		method: 'PATCH', body: { role: 'administrator' },
	});
	const secondPromotion = await ownerClient.request(`/api/admin/accounts/${secondCustomer.id}/role`, {
		method: 'PATCH', body: { role: 'administrator' },
	});
	assert.equal(firstPromotion.response.status, 200);
	assert.equal(secondPromotion.response.status, 200);
	assert.deepEqual(db.prepare('SELECT permission_key FROM user_permissions WHERE user_id = ?').all(firstCustomer.id), []);
	const firstEmployee = createClient(baseUrl);
	await login(firstEmployee, 'employee.first');
	const secondEmployee = createClient(baseUrl);
	await login(secondEmployee, 'employee.second');
	assert.deepEqual((await firstEmployee.request('/api/account/permissions')).data.permissions, []);
	assert.equal((await firstEmployee.request('/api/admin/accounts')).response.status, 403);
	assert.deepEqual((await firstEmployee.request('/api/auth/me')).data.user.role, 'administrator');

	const employeePermissions = await ownerClient.request(`/api/admin/employees/${firstCustomer.id}/permissions`);
	assert.equal(employeePermissions.response.status, 200);
	assert.deepEqual(employeePermissions.data.employee.permissions, []);
	db.exec(`CREATE TEMP TRIGGER fail_audit_insert BEFORE INSERT ON audit_logs
		BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`);
	assert.throws(() => updateEmployeePermissions(db, firstCustomer.id, [
		{ key: 'customers.accounts.view', allowed: true },
	], ownerRecord.id), /forced audit failure/);
	assert.deepEqual(db.prepare('SELECT permission_key FROM user_permissions WHERE user_id = ?').all(firstCustomer.id), []);
	db.exec('DROP TRIGGER fail_audit_insert');

	const saveFirstPermissions = await ownerClient.request(`/api/admin/employees/${firstCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [
			{ key: 'customers.accounts.view', allowed: true },
			{ key: 'customers.players.promote', allowed: true },
		] },
	});
	const saveSecondPermissions = await ownerClient.request(`/api/admin/employees/${secondCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [{ key: 'customers.accounts.view', allowed: true }] },
	});
	assert.equal(saveFirstPermissions.response.status, 200);
	assert.equal(saveSecondPermissions.response.status, 200);
	assert.deepEqual(saveFirstPermissions.data.employee.permissions.sort(), ['customers.accounts.view', 'customers.players.promote']);
	assert.deepEqual(saveSecondPermissions.data.employee.permissions, ['customers.accounts.view']);
	assert.deepEqual(
		db.prepare('SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key').all(firstCustomer.id)
			.map(({ permission_key }) => permission_key),
		['customers.accounts.view', 'customers.players.promote'],
	);

	const firstEffectivePermissions = await firstEmployee.request('/api/account/permissions');
	assert.deepEqual(firstEffectivePermissions.data.permissions, ['customers.accounts.view', 'customers.players.promote']);
	const secondEffectivePermissions = await secondEmployee.request('/api/account/permissions');
	assert.deepEqual(secondEffectivePermissions.data.permissions, ['customers.accounts.view']);
	const firstSearch = await firstEmployee.request('/api/admin/accounts?search=customer');
	const secondSearch = await secondEmployee.request('/api/admin/accounts?search=customer');
	assert.equal(firstSearch.response.status, 200);
	assert.equal(secondSearch.response.status, 200);
	assert.equal(Object.hasOwn(firstSearch.data.accounts[0], 'email'), false);

	const firstAction = await firstEmployee.request(`/api/admin/accounts/${targetOne.id}/role`, {
		method: 'PATCH', body: { role: 'player' },
	});
	const secondAction = await secondEmployee.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'player' },
	});
	assert.equal(firstAction.response.status, 200);
	assert.equal(firstAction.data.account.role, 'player');
	assert.equal(secondAction.response.status, 403);

	const demoteTargetToPlayer = await ownerClient.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'player' },
	});
	assert.equal(demoteTargetToPlayer.response.status, 200);
	const deniedDemotion = await firstEmployee.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'regular' },
	});
	assert.equal(deniedDemotion.response.status, 403);

	const grantDemotion = await ownerClient.request(`/api/admin/employees/${firstCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [
			{ key: 'customers.accounts.view', allowed: true },
			{ key: 'customers.players.promote', allowed: true },
			{ key: 'customers.players.demote', allowed: true },
		] },
	});
	assert.equal(grantDemotion.response.status, 200);
	assert.deepEqual(
		(await firstEmployee.request('/api/account/permissions')).data.permissions,
		['customers.accounts.view', 'customers.players.demote', 'customers.players.promote'],
	);
	const allowedDemotion = await firstEmployee.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'regular' },
	});
	assert.equal(allowedDemotion.response.status, 200);
	assert.equal(allowedDemotion.data.account.role, 'regular');

	const selfEditDenied = await firstEmployee.request(`/api/admin/employees/${firstCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [{ key: 'customers.accounts.view', allowed: false }] },
	});
	assert.equal(selfEditDenied.response.status, 403);
	const privilegeEscalationDenied = await firstEmployee.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'super_admin' },
	});
	assert.equal(privilegeEscalationDenied.response.status, 422);

	const revoke = await ownerClient.request(`/api/admin/employees/${firstCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [] },
	});
	assert.equal(revoke.response.status, 200);
	assert.deepEqual(revoke.data.employee.permissions, []);
	assert.equal((await firstEmployee.request('/api/account')).response.status, 200);
	assert.deepEqual((await firstEmployee.request('/api/account/permissions')).data.permissions, []);
	assert.equal((await firstEmployee.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'player' },
	})).response.status, 403);

	const demotion = await ownerClient.request(`/api/admin/accounts/${firstCustomer.id}/role`, {
		method: 'PATCH', body: { role: 'regular' },
	});
	assert.equal(demotion.response.status, 200);
	assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions WHERE user_id = ?').get(firstCustomer.id).count, 0);
	assert.equal((await firstEmployee.request('/api/account')).response.status, 401);
	const rePromotion = await ownerClient.request(`/api/admin/accounts/${firstCustomer.id}/role`, {
		method: 'PATCH', body: { role: 'administrator' },
	});
	assert.equal(rePromotion.response.status, 200);
	assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions WHERE user_id = ?').get(firstCustomer.id).count, 0);

	const unauthenticated = createClient(baseUrl);
	await unauthenticated.initializeCsrf();
	assert.equal((await unauthenticated.request('/api/admin/employees')).response.status, 401);
	const regularClient = createClient(baseUrl);
	await login(regularClient, 'customer.one');
	assert.equal((await regularClient.request('/api/admin/employees')).response.status, 403);
	const playerRole = await ownerClient.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'player' },
	});
	assert.equal(playerRole.response.status, 200);
	const playerClient = createClient(baseUrl);
	await login(playerClient, 'customer.two');
	assert.equal((await playerClient.request('/api/admin/employees')).response.status, 403);
	assert.equal((await regularClient.request('/api/admin/audit-logs')).response.status, 403);
	const playerPromotionToEmployee = await ownerClient.request(`/api/admin/accounts/${targetTwo.id}/role`, {
		method: 'PATCH', body: { role: 'administrator' },
	});
	assert.equal(playerPromotionToEmployee.response.status, 200);
	assert.equal(playerPromotionToEmployee.data.account.role, 'administrator');
	assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions WHERE user_id = ?').get(targetTwo.id).count, 0);

	const auditResult = await ownerClient.request('/api/admin/audit-logs?limit=100');
	assert.equal(auditResult.response.status, 200);
	const firstPermissionAudit = auditResult.data.entries.find((entry) => entry.action === 'employee.permissions.changed'
		&& entry.after.permissions.length === 2);
	assert.equal(firstPermissionAudit.actor.type, 'user');
	assert.equal(firstPermissionAudit.actor.userId, ownerRecord.id);
	assert.deepEqual(firstPermissionAudit.after.permissions, ['customers.accounts.view', 'customers.players.promote']);
	assert.equal(JSON.stringify(auditResult.data).includes('password_hash'), false);
	assert.equal(JSON.stringify(auditResult.data).includes('session_secret'), false);

	const wrongPermissionName = await ownerClient.request(`/api/admin/employees/${secondCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [{ key: 'owners.manage', allowed: true }] },
	});
	assert.equal(wrongPermissionName.response.status, 422);
	const invalidPermissionValue = await ownerClient.request(`/api/admin/employees/${secondCustomer.id}/permissions`, {
		method: 'PUT',
		body: { permissions: [{ key: 'inventory.view', allowed: 'yes' }] },
	});
	assert.equal(invalidPermissionValue.response.status, 422);
});
