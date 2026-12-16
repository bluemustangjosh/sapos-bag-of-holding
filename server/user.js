import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

export const permissionDefinitions = Object.freeze([
	{ key: 'inventory.view', category: 'inventory', description: 'View inventory' },
	{ key: 'inventory.products.add', category: 'inventory', description: 'Add products' },
	{ key: 'inventory.products.edit', category: 'inventory', description: 'Edit product information' },
	{ key: 'inventory.products.delete', category: 'inventory', description: 'Archive products (no permanent deletion)' },
	{ key: 'inventory.quantities.adjust', category: 'inventory', description: 'Adjust inventory quantities' },
	{ key: 'inventory.categories.manage', category: 'inventory', description: 'Manage categories' },
	{ key: 'pricing.regular.change', category: 'pricing', description: 'Change Regular prices' },
	{ key: 'pricing.player.change', category: 'pricing', description: 'Change Player prices' },
	{ key: 'customers.accounts.view', category: 'customers', description: 'View customer accounts' },
	{ key: 'customers.players.promote', category: 'customers', description: 'Promote Regular customers to Players' },
	{ key: 'customers.players.demote', category: 'customers', description: 'Demote Players to Regular customers' },
	{ key: 'orders.view', category: 'orders_preorders', description: 'View orders' },
	{ key: 'preorders.allocations.manage', category: 'orders_preorders', description: 'Manage preorder allocations' },
	{ key: 'preorders.limits.set', category: 'orders_preorders', description: 'Set preorder purchase limits' },
	{ key: 'orders.pickups.process', category: 'orders_preorders', description: 'Process customer pickups' },
	{ key: 'orders.cancel', category: 'orders_preorders', description: 'Cancel orders' },
	{ key: 'finance.sales_reports.view', category: 'financial', description: 'View sales reports' },
	{ key: 'finance.transactions.view', category: 'financial', description: 'View transactions' },
	{ key: 'finance.refunds.issue', category: 'financial', description: 'Issue refunds' },
	{ key: 'owners.manage', category: 'super_admin', description: 'Manage Owner privileges' },
	{ key: 'system.settings.manage', category: 'super_admin', description: 'Manage system settings' },
	{ key: 'integrations.manage', category: 'super_admin', description: 'Manage application integrations' },
].map((definition) => Object.freeze({
	...definition,
	introducedInMilestone: 'Stage Two, Milestone 2',
})));

const implementedPermissionKeys = new Set([
	'inventory.view',
	'inventory.products.add',
	'inventory.products.edit',
	'inventory.products.delete',
	'inventory.quantities.adjust',
	'inventory.categories.manage',
	'pricing.regular.change',
	'pricing.player.change',
	'customers.accounts.view',
	'customers.players.promote',
	'customers.players.demote',
	'owners.manage',
]);

export function getPermissionCatalog() {
	return permissionDefinitions.map((definition) => ({
		...definition,
		implemented: implementedPermissionKeys.has(definition.key),
	}));
}

function isAssignableEmployeePermission(db, key) {
	const permission = db.prepare('SELECT category FROM permissions WHERE permission_key = ?').get(key);
	return Boolean(permission && permission.category !== 'super_admin');
}

export function isOwnerOrSuperAdministrator(account) {
	return account?.role === 'owner' || account?.role === 'super_admin';
}

function recordAudit(db, { actor, operatorLabel, targetId, action, before, after }) {
	const actorType = operatorLabel ? 'operator' : 'user';
	db.prepare(`INSERT INTO audit_logs (
		actor_type, actor_user_id, actor_label, target_user_id, action,
		before_json, after_json, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
		actorType,
		operatorLabel ? null : actor.id,
		operatorLabel || actor.username,
		targetId ?? null,
		action,
		before === undefined ? null : JSON.stringify(before),
		after === undefined ? null : JSON.stringify(after),
		new Date().toISOString(),
	);
}

const usernamePattern = /^[A-Za-z0-9_.]{3,30}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const dummyHash = argon2.hash(randomBytes(32), { type: argon2.argon2id });

export function normalizeUsername(username) {
	return username.trim().normalize('NFKC').toLowerCase();
}

export function normalizeEmail(email) {
	return email.trim().normalize('NFKC').toLowerCase();
}

export function getSafeAccount(row) {
	if (!row) return null;
	return {
		id: row.id,
		username: row.username,
		firstName: row.first_name,
		lastName: row.last_name,
		email: row.email,
		role: row.role,
		profileComplete: Boolean(row.first_name && row.last_name && row.email),
	};
}

export function getAccountById(db, id) {
	return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
}

export function getEffectivePermissionKeys(db, account) {
	if (!account) return [];
	if (account.role === 'super_admin') {
		return db.prepare('SELECT permission_key FROM permissions ORDER BY permission_key')
			.all().map(({ permission_key }) => permission_key);
	}
	if (account.role === 'owner') {
		return db.prepare(`SELECT permission_key FROM permissions
			WHERE category != 'super_admin' ORDER BY permission_key`)
			.all().map(({ permission_key }) => permission_key);
	}
	if (account.role !== 'administrator') return [];
	return db.prepare(`SELECT permission_key FROM user_permissions
		WHERE user_id = ? ORDER BY permission_key`).all(account.id)
		.map(({ permission_key }) => permission_key);
}

export function hasPermission(db, account, permissionKey) {
	if (!account) return false;
	const permission = db.prepare('SELECT category FROM permissions WHERE permission_key = ?').get(permissionKey);
	if (!permission) return false;
	if (account.role === 'super_admin') return true;
	if (account.role === 'owner') return permission.category !== 'super_admin';
	if (account.role !== 'administrator') return false;
	return Boolean(db.prepare(`SELECT 1 FROM user_permissions
		WHERE user_id = ? AND permission_key = ?`).get(account.id, permissionKey));
}

export function getSafeEffectivePermissionKeys(db, account) {
	return getEffectivePermissionKeys(db, account);
}

export function validatePassword(password) {
	if (typeof password !== 'string') return ['Password is required.'];
	const length = Array.from(password).length;
	if (length < 15 || length > 128) return ['Password must be between 15 and 128 characters.'];
	return [];
}

function validateUsername(username) {
	if (typeof username !== 'string') return { error: 'Username is required.' };
	const trimmed = username.trim();
	if (!usernamePattern.test(trimmed)) {
		return { error: 'Username must be 3–30 characters using ASCII letters, numbers, underscores, or periods.' };
	}
	return { value: trimmed, key: normalizeUsername(trimmed) };
}

function validateName(value, label) {
	if (typeof value !== 'string' || !value.trim()) return { error: `${label} is required.` };
	const trimmed = value.trim();
	if (Array.from(trimmed).length > 80) return { error: `${label} must be no longer than 80 characters.` };
	return { value: trimmed };
}

function validateEmail(email) {
	if (typeof email !== 'string' || !email.trim()) return { error: 'Email is required.' };
	const trimmed = email.trim();
	if (Array.from(trimmed).length > 254 || !emailPattern.test(trimmed)) {
		return { error: 'Enter a valid email address no longer than 254 characters.' };
	}
	return { value: trimmed, key: normalizeEmail(trimmed) };
}

export function validateRegistration(body) {
	const errors = [];
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return { account: null, password: null, errors: ['Registration details are invalid.'] };
	}
	if (Object.hasOwn(body, 'role') || Object.hasOwn(body, 'admin')) {
		errors.push('Account roles cannot be assigned during registration.');
	}
	const allowed = new Set(['username', 'firstName', 'lastName', 'email', 'password']);
	if (Object.keys(body).some((key) => !allowed.has(key))) {
		errors.push('Registration contains unsupported fields.');
	}
	const username = validateUsername(body.username);
	const firstName = validateName(body.firstName, 'First name');
	const lastName = validateName(body.lastName, 'Last name');
	const email = validateEmail(body.email);
	errors.push(...[username, firstName, lastName, email].flatMap((field) => field.error ? [field.error] : []));
	errors.push(...validatePassword(body.password));
	if (errors.length) return { account: null, password: null, errors };
	return {
		account: {
			username: username.value,
			usernameKey: username.key,
			firstName: firstName.value,
			lastName: lastName.value,
			email: email.value,
			emailKey: email.key,
		},
		password: body.password,
		errors,
	};
}

export function validateProfileUpdate(body) {
	const errors = [];
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return { changes: null, errors: ['Profile details are invalid.'], requiresCurrentPassword: false };
	}
	if (Object.hasOwn(body, 'role') || Object.hasOwn(body, 'admin') || Object.hasOwn(body, 'password_hash')) {
		errors.push('Account permissions and password hashes cannot be changed through profile management.');
	}
	const allowed = new Set(['username', 'firstName', 'lastName', 'email', 'currentPassword']);
	if (Object.keys(body).some((key) => !allowed.has(key))) errors.push('Profile contains unsupported fields.');
	const changes = {};
	if (Object.hasOwn(body, 'username')) {
		const username = validateUsername(body.username);
		if (username.error) errors.push(username.error);
		else Object.assign(changes, { username: username.value, usernameKey: username.key });
	}
	if (Object.hasOwn(body, 'firstName')) {
		const firstName = validateName(body.firstName, 'First name');
		if (firstName.error) errors.push(firstName.error);
		else changes.firstName = firstName.value;
	}
	if (Object.hasOwn(body, 'lastName')) {
		const lastName = validateName(body.lastName, 'Last name');
		if (lastName.error) errors.push(lastName.error);
		else changes.lastName = lastName.value;
	}
	if (Object.hasOwn(body, 'email')) {
		const email = validateEmail(body.email);
		if (email.error) errors.push(email.error);
		else Object.assign(changes, { email: email.value, emailKey: email.key });
	}
	if (Object.keys(changes).length === 0) errors.push('Provide at least one profile field to update.');
	return { changes, errors };
}

export async function verifyCurrentPassword(password, passwordHash) {
	if (typeof password !== 'string') return false;
	return argon2.verify(passwordHash, password);
}

export async function registerAccount(db, account, password) {
	const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
	const timestamp = new Date().toISOString();
	const result = db.prepare(`
		INSERT INTO users (
			username, username_key, first_name, last_name, email, email_key,
			password_hash, role, session_version, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, 'regular', 0, ?, ?)
	`).run(
		account.username, account.usernameKey, account.firstName, account.lastName,
		account.email, account.emailKey, passwordHash, timestamp, timestamp,
	);
	return getAccountById(db, result.lastInsertRowid);
}

export async function authenticateAccount(db, username, password) {
	const candidate = typeof username === 'string' ? normalizeUsername(username) : '';
	const row = candidate ? db.prepare('SELECT * FROM users WHERE username_key = ?').get(candidate) : null;
	const secret = typeof password === 'string' ? password : 'invalid-password';
	const verified = await argon2.verify(row ? row.password_hash : await dummyHash, secret);
	if (!row || typeof password !== 'string' || !password || !verified) return null;
	return row;
}

export async function updateAccountProfile(db, row, body) {
	const result = validateProfileUpdate(body);
	if (result.errors.length) return { account: null, errors: result.errors, status: 422 };
	const usernameChanged = Object.hasOwn(result.changes, 'username')
		&& result.changes.username !== row.username;
	const emailChanged = Object.hasOwn(result.changes, 'email')
		&& result.changes.email !== row.email;
	if (usernameChanged || emailChanged) {
		if (typeof body.currentPassword !== 'string' || !body.currentPassword) {
			return { account: null, errors: ['Current password is required for username or email changes.'], status: 422 };
		}
		if (!(await verifyCurrentPassword(body.currentPassword, row.password_hash))) {
			return { account: null, errors: ['Current password is incorrect.'], status: 422 };
		}
	}

	const changes = result.changes;
	const username = changes.username ?? row.username;
	const usernameKey = changes.usernameKey ?? row.username_key;
	const firstName = changes.firstName ?? row.first_name;
	const lastName = changes.lastName ?? row.last_name;
	const email = Object.hasOwn(changes, 'email') ? changes.email : row.email;
	const emailKey = Object.hasOwn(changes, 'emailKey') ? changes.emailKey : row.email_key;
	const timestamp = new Date().toISOString();
	const update = db.prepare(`
		UPDATE users SET username = ?, username_key = ?, first_name = ?, last_name = ?,
			email = ?, email_key = ?, updated_at = ?
		WHERE id = ?
	`).run(username, usernameKey, firstName, lastName, email, emailKey, timestamp, row.id);
	if (update.changes !== 1) return { account: null, errors: ['Account could not be updated.'], status: 409 };
	return { account: getAccountById(db, row.id), errors: [], status: 200 };
}

export async function changeAccountPassword(db, row, currentPassword, newPassword) {
	const errors = validatePassword(newPassword);
	if (typeof currentPassword !== 'string' || !currentPassword) errors.push('Current password is required.');
	if (errors.length) return { account: null, errors, status: 422 };
	if (!(await verifyCurrentPassword(currentPassword, row.password_hash))) {
		return { account: null, errors: ['Current password is incorrect.'], status: 422 };
	}
	const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
	const update = db.prepare(`
		UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = ?
		WHERE id = ? AND password_hash = ?
	`).run(passwordHash, new Date().toISOString(), row.id, row.password_hash);
	if (update.changes !== 1) return { account: null, errors: ['Account changed during this request. Try again.'], status: 409 };
	return { account: getAccountById(db, row.id), errors: [], status: 200 };
}

export async function provisionAdministrator(db, input) {
	const validated = validateRegistration(input);
	if (validated.errors.length) return { account: null, errors: validated.errors, status: 422 };
	try {
		const passwordHash = await argon2.hash(validated.password, { type: argon2.argon2id });
		const timestamp = new Date().toISOString();
		const create = db.transaction(() => {
			const result = db.prepare(`
				INSERT INTO users (
					username, username_key, first_name, last_name, email, email_key,
					password_hash, role, session_version, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, 'administrator', 0, ?, ?)
			`).run(
				validated.account.username, validated.account.usernameKey, validated.account.firstName,
				validated.account.lastName, validated.account.email, validated.account.emailKey,
				passwordHash, timestamp, timestamp,
			);
			recordAudit(db, {
				operatorLabel: 'trusted operator: provision-administrator',
				targetId: result.lastInsertRowid,
				action: 'account.administrator.provisioned',
				after: { role: 'administrator' },
			});
			return getSafeAccount(getAccountById(db, result.lastInsertRowid));
		});
		return { account: create.immediate(), errors: [], status: 201 };
	} catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
			return { account: null, errors: ['Registration details are unavailable.'], status: 409 };
		}
		throw error;
	}
}

export async function recoverAdministrator(db, username, newPassword) {
	const errors = validatePassword(newPassword);
	if (typeof username !== 'string' || !username.trim()) errors.push('Administrator username is required.');
	if (errors.length) return { errors, status: 422 };
	const row = db.prepare('SELECT * FROM users WHERE username_key = ?').get(normalizeUsername(username));
	if (!row || row.role !== 'administrator') {
		return { errors: ['Administrator account not found.'], status: 404 };
	}
	const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
	const recover = db.transaction(() => {
		const update = db.prepare(`
			UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = ?
			WHERE id = ? AND role = 'administrator' AND password_hash = ?
		`).run(passwordHash, new Date().toISOString(), row.id, row.password_hash);
		if (update.changes !== 1) return { errors: ['Administrator account changed during recovery. Try again.'], status: 409 };
		recordAudit(db, {
			operatorLabel: 'trusted operator: recover-administrator',
			targetId: row.id,
			action: 'account.administrator.password.recovered',
			after: { passwordReset: true, sessionsInvalidated: true },
		});
		return { errors: [], status: 200 };
	});
	return recover.immediate();
}

export function isUniqueConstraint(error) {
	return error?.code === 'SQLITE_CONSTRAINT_UNIQUE' || error?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}

function currentTimestamp() {
	return new Date().toISOString();
}

function readActor(db, actorId) {
	return db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(actorId) ?? null;
}

function assignedPermissions(db, userId) {
	return db.prepare('SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key')
		.all(userId).map(({ permission_key }) => permission_key);
}

function getOwnerManagementAccount(row) {
	return {
		id: row.id,
		username: row.username,
		firstName: row.first_name,
		lastName: row.last_name,
		role: row.role,
	};
}

function searchAccountRows(db, searchTerm, roleClause) {
	const term = normalizeUsername(searchTerm);
	const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
	return db.prepare(`SELECT id, username, first_name, last_name, role
		FROM users
		WHERE ${roleClause}
			AND (? = '' OR username_key LIKE ? ESCAPE '\\'
				OR lower(COALESCE(first_name, '')) LIKE ? ESCAPE '\\'
				OR lower(COALESCE(last_name, '')) LIKE ? ESCAPE '\\'
				OR COALESCE(email_key, '') LIKE ? ESCAPE '\\')
		ORDER BY username_key LIMIT 50`)
		.all(term, pattern, pattern, pattern, pattern)
		.map((account) => ({
			id: account.id,
			username: account.username,
			firstName: account.first_name,
			lastName: account.last_name,
			role: account.role,
		}));
}

export function searchCustomers(db, searchTerm = '') {
	return searchAccountRows(db, searchTerm, "role IN ('regular', 'player')");
}

export function searchAccountsForOwnerManagement(db, searchTerm = '') {
	return searchAccountRows(db, searchTerm, "role IN ('regular', 'player', 'administrator', 'owner')");
}

export function listEmployees(db) {
	const accounts = db.prepare(`SELECT id, username, first_name, last_name
		FROM users WHERE role = 'administrator' ORDER BY username_key`).all();
	const permissions = db.prepare(`SELECT user_id, permission_key
		FROM user_permissions ORDER BY permission_key`).all();
	const byUser = new Map(accounts.map((account) => [account.id, []]));
	for (const permission of permissions) byUser.get(permission.user_id)?.push(permission.permission_key);
	return accounts.map((account) => ({
		id: account.id,
		username: account.username,
		firstName: account.first_name,
		lastName: account.last_name,
		role: 'administrator',
		permissions: byUser.get(account.id) ?? [],
	}));
}

export function getEmployeePermissions(db, employeeId) {
	const employee = db.prepare(`SELECT id, username, first_name, last_name
		FROM users WHERE id = ? AND role = 'administrator'`).get(employeeId);
	if (!employee) return { employee: null, errors: ['Administrator employee not found.'], status: 404 };
	return {
		employee: {
			id: employee.id,
			username: employee.username,
			firstName: employee.first_name,
			lastName: employee.last_name,
			role: 'administrator',
			permissions: assignedPermissions(db, employeeId),
		},
		errors: [],
		status: 200,
	};
}

export function changeManagedRole(db, targetId, role, actorId) {
	if (!['regular', 'player', 'administrator'].includes(role)) {
		return { account: null, errors: ['Only Regular, Player, or Administrator role changes are allowed.'], status: 422 };
	}
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!actor) return { account: null, errors: ['You need to log in.'], status: 401 };
		const ownerAuthority = isOwnerOrSuperAdministrator(actor);
		const requiredPermission = role === 'player'
			? 'customers.players.promote'
			: role === 'regular' ? 'customers.players.demote' : null;
		if (!ownerAuthority && (!requiredPermission || !hasPermission(db, actor, requiredPermission))) {
			return { account: null, errors: ['You do not have permission to change this account role.'], status: 403 };
		}
		const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
		if (!existing) return { account: null, errors: ['Account not found.'], status: 404 };
		if (!['regular', 'player', 'administrator'].includes(existing.role)) {
			return { account: null, errors: ['Owner and Super Administrator roles cannot be changed here.'], status: 403 };
		}
		if (!ownerAuthority && (role === 'administrator' || existing.role === 'administrator')) {
			return { account: null, errors: ['Only Owners and Super Administrators can manage Administrator accounts.'], status: 403 };
		}
		const allowed = (existing.role === 'regular' && ['player', 'administrator'].includes(role))
			|| (existing.role === 'player' && ['regular', 'administrator'].includes(role))
			|| (existing.role === 'administrator' && role === 'regular');
		if (!allowed && existing.role !== role) {
			return { account: null, errors: ['That account role transition is not allowed.'], status: 422 };
		}
		if (existing.role !== role) {
			const previousPermissions = existing.role === 'administrator'
				? assignedPermissions(db, existing.id)
				: [];
			const update = db.prepare(`UPDATE users
				SET role = ?, session_version = session_version + 1, updated_at = ?
				WHERE id = ? AND role = ?`).run(role, currentTimestamp(), targetId, existing.role);
			if (update.changes !== 1) return { account: null, errors: ['Account changed during this request. Try again.'], status: 409 };
			recordAudit(db, {
				actor,
				targetId,
				action: 'account.role.changed',
				before: { role: existing.role, permissions: previousPermissions },
				after: { role, permissions: [] },
			});
		}
		const updated = db.prepare('SELECT id, username, first_name, last_name, role FROM users WHERE id = ?').get(targetId);
		return {
			account: {
				id: updated.id,
				username: updated.username,
				firstName: updated.first_name,
				lastName: updated.last_name,
				role: updated.role,
			},
			errors: [],
			status: 200,
		};
	});
	return apply.immediate();
}

export function updateEmployeePermissions(db, targetId, requestedPermissions, actorId) {
	if (!Array.isArray(requestedPermissions)) {
		return { employee: null, errors: ['Permissions must be an array.'], status: 422 };
	}
	const requested = new Set();
	for (const entry of requestedPermissions) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)
			|| Object.keys(entry).length !== 2
			|| typeof entry.key !== 'string'
			|| typeof entry.allowed !== 'boolean'
			|| !isAssignableEmployeePermission(db, entry.key)
			|| requested.has(entry.key)) {
			return { employee: null, errors: ['Each permission must contain a unique valid key and Yes/No value.'], status: 422 };
		}
		requested.add(entry.key);
	}

	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!isOwnerOrSuperAdministrator(actor)) {
			return { employee: null, errors: ['Owner or Super Administrator access is required.'], status: actor ? 403 : 401 };
		}
		if (targetId === actor.id) {
			return { employee: null, errors: ['You cannot modify your own employee permissions.'], status: 403 };
		}
		const employee = db.prepare("SELECT id, username, first_name, last_name FROM users WHERE id = ? AND role = 'administrator'").get(targetId);
		if (!employee) return { employee: null, errors: ['Administrator employee not found.'], status: 404 };
		const before = assignedPermissions(db, targetId);
		const after = [...requested].filter((key) => requestedPermissions.find((entry) => entry.key === key).allowed).sort();
		if (before.join('\0') !== after.join('\0')) {
			const timestamp = currentTimestamp();
			db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(targetId);
			const insert = db.prepare(`INSERT INTO user_permissions (user_id, permission_key, granted_by, granted_at)
				VALUES (?, ?, ?, ?)`);
			for (const permissionKey of after) insert.run(targetId, permissionKey, actor.id, timestamp);
			recordAudit(db, {
				actor,
				targetId,
				action: 'employee.permissions.changed',
				before: { permissions: before },
				after: { permissions: after },
			});
		}
		return {
			employee: {
				id: employee.id,
				username: employee.username,
				firstName: employee.first_name,
				lastName: employee.last_name,
				role: 'administrator',
				permissions: after,
			},
			errors: [],
			status: 200,
		};
	});
	return apply.immediate();
}

export function changeOwnerRole(db, targetId, role, actorId) {
	if (!['owner', 'regular'].includes(role)) {
		return { account: null, errors: ['Owner management may only promote to Owner or revoke Owner status to Regular.'], status: 422 };
	}
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (actor?.role !== 'super_admin') {
			return { account: null, errors: ['Super Administrator access is required.'], status: actor ? 403 : 401 };
		}
		if (targetId === actor.id) {
			return { account: null, errors: ['Super Administrator privileges cannot be changed here.'], status: 403 };
		}
		const existing = db.prepare(`SELECT id, username, first_name, last_name, role
			FROM users WHERE id = ?`).get(targetId);
		if (!existing) return { account: null, errors: ['Account not found.'], status: 404 };
		if (existing.role === 'super_admin') {
			return { account: null, errors: ['Super Administrator privileges cannot be changed through the website.'], status: 403 };
		}
		if (role === 'owner' && existing.role === 'owner') {
			return { account: getOwnerManagementAccount(existing), errors: [], status: 200 };
		}
		if (role === 'regular' && existing.role !== 'owner') {
			return { account: null, errors: ['Only an Owner can have Owner privileges revoked.'], status: 422 };
		}
		const previousPermissions = existing.role === 'administrator'
			? assignedPermissions(db, existing.id)
			: [];
		const update = db.prepare(`UPDATE users
			SET role = ?, session_version = session_version + 1, updated_at = ?
			WHERE id = ? AND role = ?`).run(role, currentTimestamp(), targetId, existing.role);
		if (update.changes !== 1) return { account: null, errors: ['Account changed during this request. Try again.'], status: 409 };
		recordAudit(db, {
			actor,
			targetId,
			action: role === 'owner' ? 'account.owner.promoted' : 'account.owner.revoked',
			before: { role: existing.role, permissions: previousPermissions },
			after: { role, permissions: [] },
		});
		const updated = db.prepare(`SELECT id, username, first_name, last_name, role
			FROM users WHERE id = ?`).get(targetId);
		return { account: getOwnerManagementAccount(updated), errors: [], status: 200 };
	});
	return apply.immediate();
}

export function listAuditLogs(db, { limit = 50, beforeId } = {}) {
	const rows = beforeId === undefined
		? db.prepare(`SELECT id, actor_type, actor_user_id, actor_label, target_user_id, action,
			before_json, after_json, created_at FROM audit_logs
			ORDER BY id DESC LIMIT ?`).all(limit)
		: db.prepare(`SELECT id, actor_type, actor_user_id, actor_label, target_user_id, action,
			before_json, after_json, created_at FROM audit_logs
			WHERE id < ? ORDER BY id DESC LIMIT ?`).all(beforeId, limit);
	return rows.map((row) => ({
		id: row.id,
		actor: { type: row.actor_type, userId: row.actor_user_id, label: row.actor_label },
		targetUserId: row.target_user_id,
		action: row.action,
		before: row.before_json === null ? null : JSON.parse(row.before_json),
		after: row.after_json === null ? null : JSON.parse(row.after_json),
		createdAt: row.created_at,
	}));
}

export function promoteSuperAdministrator(db, username, confirmedUsername) {
	if (typeof username !== 'string' || !usernamePattern.test(username)
		|| typeof confirmedUsername !== 'string' || confirmedUsername !== username) {
		return { errors: ['The exact account username confirmation is required.'], status: 422 };
	}
	const apply = db.transaction(() => {
		const existing = db.prepare('SELECT * FROM users WHERE username_key = ?').get(normalizeUsername(username));
		if (!existing || existing.username !== username) {
			return { errors: ['The exact account username was not found.'], status: 404 };
		}
		if (!['regular', 'administrator'].includes(existing.role)) {
			return { errors: ['Only existing Regular or Administrator accounts can be promoted to Super Administrator.'], status: 422 };
		}
		const previousPermissions = assignedPermissions(db, existing.id);
		const update = db.prepare(`UPDATE users
			SET role = 'super_admin', session_version = session_version + 1, updated_at = ?
			WHERE id = ? AND role IN ('regular', 'administrator')`).run(currentTimestamp(), existing.id);
		if (update.changes !== 1) return { errors: ['Account changed during this request. Try again.'], status: 409 };
		recordAudit(db, {
			operatorLabel: 'trusted operator: promote-super-admin',
			targetId: existing.id,
			action: 'account.super_admin.promoted',
			before: { role: existing.role, permissions: previousPermissions },
			after: { role: 'super_admin', permissions: [] },
		});
		return { account: getSafeAccount(db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id)), errors: [], status: 200 };
	});
	return apply.immediate();
}

export async function recoverSuperAdministrator(db, username, newPassword) {
	const errors = validatePassword(newPassword);
	if (typeof username !== 'string' || !username.trim()) errors.push('Super Administrator username is required.');
	if (errors.length) return { errors, status: 422 };
	const account = db.prepare('SELECT * FROM users WHERE username_key = ?').get(normalizeUsername(username));
	if (!account || account.role !== 'super_admin') {
		return { errors: ['Super Administrator account not found.'], status: 404 };
	}
	const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
	const apply = db.transaction(() => {
		const update = db.prepare(`UPDATE users
			SET password_hash = ?, session_version = session_version + 1, updated_at = ?
			WHERE id = ? AND role = 'super_admin' AND password_hash = ?`)
			.run(passwordHash, currentTimestamp(), account.id, account.password_hash);
		if (update.changes !== 1) return { errors: ['Super Administrator account changed during recovery. Try again.'], status: 409 };
		recordAudit(db, {
			operatorLabel: 'trusted operator: recover-super-admin',
			targetId: account.id,
			action: 'account.super_admin.password.recovered',
			after: { passwordReset: true, sessionsInvalidated: true },
		});
		return { errors: [], status: 200 };
	});
	return apply.immediate();
}
