import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import argon2 from 'argon2';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMigration, migrate, openDatabase } from '../migrate.js';
import * as initialMigration from '../migrations/001-initial-schema.js';
import * as accountMigration from '../migrations/002-account-roles-and-sessions.js';
import * as managementMigration from '../migrations/003-management-permissions-audit.js';
import {
	promoteSuperAdministrator,
	provisionAdministrator,
	recoverSuperAdministrator,
	validateRegistration,
} from '../user.js';
import { createApp } from '../index.js';
import { SQLiteSessionStore } from '../session-store.js';

const sessionSecret = randomBytes(32).toString('base64url');
const clientOrigin = 'http://localhost:8080';
const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
const databases = [];
const forbiddenResponseKeys = new Set([
	'password',
	'password_hash',
	'passwordHash',
	'session',
	'sessionId',
	'session_id',
	'sessionVersion',
	'session_version',
	'sid',
	'sess',
	'cookie',
]);

function assertNoSensitiveResponseFields(value, parentPath = 'response') {
	if (!value || typeof value !== 'object') return;
	for (const [key, nested] of Object.entries(value)) {
		assert.equal(forbiddenResponseKeys.has(key), false, `${parentPath}.${key} was exposed`);
		assertNoSensitiveResponseFields(nested, `${parentPath}.${key}`);
	}
}

async function startServer(db = openDatabase(':memory:')) {
	databases.push(db);
	await migrate(db);
	const app = createApp(db, { sessionSecret, clientOrigin });
	const server = app.listen(0, '127.0.0.1');
	servers.push(server);
	await new Promise((resolve, reject) => {
		server.once('listening', resolve);
		server.once('error', reject);
	});
	return { app, db, server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function createClient(baseUrl) {
	let cookie = '';
	let csrfToken = '';
	return {
		get csrfToken() { return csrfToken; },
		get cookie() { return cookie; },
		async request(path, { method = 'GET', body, csrf = true, csrfToken: csrfTokenOverride, origin = clientOrigin } = {}) {
			const headers = {};
			if (cookie) headers.Cookie = cookie;
			if (origin) headers.Origin = origin;
			if (body !== undefined) headers['Content-Type'] = 'application/json';
			if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
				headers['X-CSRF-Token'] = csrfTokenOverride ?? csrfToken;
			}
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

const validRegistration = (suffix = 'one') => ({
	username: `customer.${suffix}`,
	firstName: 'First',
	lastName: 'Customer',
	email: `customer.${suffix}@example.test`,
	password: 'correct horse battery!',
});

after(async () => {
	for (const server of servers) {
		await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	}
	for (const db of databases) {
		if (db.open) db.close();
	}
});

test('migration 002 preserves legacy identity and rolls back canonical collisions', async () => {
	const db = openDatabase(':memory:');
	try {
		db.exec(`CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`);
		applyMigration(db, initialMigration);
		db.prepare('INSERT INTO users (id, username, password_hash, admin) VALUES (?, ?, ?, ?)').run(17, 'LegacyAdmin', '$argon2id$admin-hash', 1);
		db.prepare('INSERT INTO users (id, username, password_hash, admin) VALUES (?, ?, ?, ?)').run(29, 'LegacyUser', '$argon2id$user-hash', 0);
		applyMigration(db, accountMigration);
		assert.deepEqual(db.prepare('SELECT id, username, password_hash, role, first_name, email FROM users ORDER BY id').all(), [
			{ id: 17, username: 'LegacyAdmin', password_hash: '$argon2id$admin-hash', role: 'administrator', first_name: null, email: null },
			{ id: 29, username: 'LegacyUser', password_hash: '$argon2id$user-hash', role: 'regular', first_name: null, email: null },
		]);
		await migrate(db);
		assert.deepEqual(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }]);
		assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get());
		assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions').get().count, 0);
		assert.equal(db.prepare('SELECT count(*) AS count FROM permissions').get().count, 22);
	} finally {
		db.close();
	}

	const conflictingDb = openDatabase(':memory:');
	try {
		conflictingDb.exec(`CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`);
		applyMigration(conflictingDb, initialMigration);
		conflictingDb.prepare('INSERT INTO users (username, password_hash, admin) VALUES (?, ?, ?)').run('Ａbc', 'hash1', 0);
		conflictingDb.prepare('INSERT INTO users (username, password_hash, admin) VALUES (?, ?, ?)').run('abc', 'hash2', 0);
		assert.throws(() => applyMigration(conflictingDb, accountMigration), /duplicate canonical username/);
		assert.equal(conflictingDb.prepare('SELECT admin FROM users WHERE username = ?').get('abc').admin, 0);
		assert.equal(conflictingDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 2').get(), undefined);
		assert.equal(conflictingDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get(), undefined);
	} finally {
		conflictingDb.close();
	}

	const emailConflictDb = openDatabase(':memory:');
	try {
		emailConflictDb.exec(`CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`);
		applyMigration(emailConflictDb, initialMigration);
		emailConflictDb.exec('ALTER TABLE users ADD COLUMN email TEXT');
		emailConflictDb.prepare('INSERT INTO users (username, password_hash, admin, email) VALUES (?, ?, ?, ?)').run('email.one', 'hash1', 0, 'same@example.test');
		emailConflictDb.prepare('INSERT INTO users (username, password_hash, admin, email) VALUES (?, ?, ?, ?)').run('email.two', 'hash2', 0, 'SAME@example.test');
		assert.throws(() => applyMigration(emailConflictDb, accountMigration), /duplicate canonical email/);
		assert.equal(emailConflictDb.prepare('SELECT email FROM users WHERE username = ?').get('email.one').email, 'same@example.test');
		assert.equal(emailConflictDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 2').get(), undefined);
	} finally {
		emailConflictDb.close();
	}
});

test('migration 003 preserves users and rolls back all schema changes on failure', async () => {
	const db = openDatabase(':memory:');
	try {
		db.exec(`CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`);
		applyMigration(db, initialMigration);
		db.prepare('INSERT INTO users (id, username, password_hash, admin) VALUES (?, ?, ?, ?)').run(17, 'LegacyAdmin', '$argon2id$preserved-admin', 1);
		db.prepare('INSERT INTO users (id, username, password_hash, admin) VALUES (?, ?, ?, ?)').run(29, 'LegacyUser', '$argon2id$preserved-user', 0);
		applyMigration(db, accountMigration);
		db.prepare(`UPDATE users SET first_name = 'Legacy', last_name = 'Admin',
			email = 'legacy.admin@example.test', email_key = 'legacy.admin@example.test' WHERE id = 17`).run();
		db.prepare('INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)')
			.run('legacy-session-id', '{"userId":17}', 1234567890);
		applyMigration(db, managementMigration);
		assert.deepEqual(db.prepare(`SELECT id, username, password_hash, first_name, last_name, email, role
			FROM users ORDER BY id`).all(), [
			{ id: 17, username: 'LegacyAdmin', password_hash: '$argon2id$preserved-admin', first_name: 'Legacy', last_name: 'Admin', email: 'legacy.admin@example.test', role: 'administrator' },
			{ id: 29, username: 'LegacyUser', password_hash: '$argon2id$preserved-user', first_name: null, last_name: null, email: null, role: 'regular' },
		]);
		assert.equal(db.prepare('SELECT count(*) AS count FROM user_permissions').get().count, 0);
		assert.deepEqual(db.prepare('SELECT sid, sess, expires FROM sessions').get(), {
			sid: 'legacy-session-id',
			sess: '{"userId":17}',
			expires: 1234567890,
		});

		const rollbackDb = openDatabase(':memory:');
		try {
			rollbackDb.exec(`CREATE TABLE schema_migrations (
				version INTEGER PRIMARY KEY,
				applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
			)`);
			applyMigration(rollbackDb, initialMigration);
			rollbackDb.prepare('INSERT INTO users (id, username, password_hash, admin) VALUES (?, ?, ?, ?)').run(41, 'RollbackUser', '$argon2id$rollback', 0);
			applyMigration(rollbackDb, accountMigration);
			assert.throws(() => applyMigration(rollbackDb, {
				version: 3,
				up(database) {
					managementMigration.up(database);
					throw new Error('injected migration failure');
				},
			}), /injected migration failure/);
			assert.equal(rollbackDb.prepare('SELECT role FROM users WHERE id = 41').get().role, 'regular');
			assert.equal(rollbackDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'permissions'").get(), undefined);
			assert.equal(rollbackDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 3').get(), undefined);
		} finally {
			rollbackDb.close();
		}
	} finally {
		db.close();
	}
});

test('trusted administrator provisioning validates input, enforces uniqueness, and stores Argon2id hashes', async () => {
	const db = openDatabase(':memory:');
	try {
		await migrate(db);
		const credentials = {
			username: 'trusted.operator',
			firstName: 'Trusted',
			lastName: 'Operator',
			email: 'trusted.operator@example.test',
			password: 'trusted administrator password!',
		};
		const invalid = await provisionAdministrator(db, { ...credentials, password: 'short' });
		assert.equal(invalid.status, 422);
		const invalidEmail = await provisionAdministrator(db, { ...credentials, email: 'not-an-email' });
		assert.equal(invalidEmail.status, 422);
		const invalidUsername = await provisionAdministrator(db, { ...credentials, username: 'x' });
		assert.equal(invalidUsername.status, 422);
		assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 0);

		const provisioned = await provisionAdministrator(db, credentials);
		assert.equal(provisioned.status, 201);
		assert.equal(provisioned.account.role, 'administrator');
		assertNoSensitiveResponseFields(provisioned);
		const stored = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(provisioned.account.id);
		assert.match(stored.password_hash, /^\$argon2id\$/);
		assert.equal(await argon2.verify(stored.password_hash, credentials.password), true);

		const duplicateUsername = await provisionAdministrator(db, {
			...credentials,
			username: 'TRUSTED.OPERATOR',
			email: 'different.address@example.test',
		});
		assert.equal(duplicateUsername.status, 409);
		const duplicateEmail = await provisionAdministrator(db, {
			...credentials,
			username: 'another.operator',
			email: 'TRUSTED.OPERATOR@EXAMPLE.TEST',
		});
		assert.equal(duplicateEmail.status, 409);
		assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 1);
	} finally {
		db.close();
	}
});

test('operator provisioning command creates an administrator in its configured isolated database', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'sapos-admin-provision-'));
	const databasePath = path.join(directory, 'operator.sqlite');
	try {
		const missingDatabasePathEnvironment = { ...process.env };
		delete missingDatabasePathEnvironment.DB_FILE;
		const rejectedDefaultDatabase = spawnSync(process.execPath, [
			path.join(serverDirectory, 'provision-admin.js'),
			'promote-super-admin',
			'--username',
			'bluemustangjosh',
		], {
			cwd: serverDirectory,
			encoding: 'utf8',
			env: missingDatabasePathEnvironment,
		});
		assert.equal(rejectedDefaultDatabase.status, 1);
		assert.match(rejectedDefaultDatabase.stderr, /DB_FILE must explicitly identify/);

		const result = spawnSync(process.execPath, [path.join(serverDirectory, 'provision-admin.js'), 'provision'], {
			cwd: serverDirectory,
			encoding: 'utf8',
			env: {
				...process.env,
				DB_FILE: databasePath,
				ADMIN_USERNAME: 'bluemustangjosh',
				ADMIN_FIRST_NAME: 'CLI',
				ADMIN_LAST_NAME: 'Operator',
				ADMIN_EMAIL: 'blue.mustang.josh@example.test',
				ADMIN_PASSWORD: 'isolated operator test password!',
			},
		});
		assert.equal(result.error, undefined);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Administrator account bluemustangjosh provisioned/);
		assert.equal(result.stdout.includes('isolated operator test password!'), false);

		const promoted = spawnSync(process.execPath, [
			path.join(serverDirectory, 'provision-admin.js'),
			'promote-super-admin',
			'--username',
			'operator.target',
		], {
			cwd: serverDirectory,
			encoding: 'utf8',
			env: {
				...process.env,
				DB_FILE: databasePath,
			},
		});
		assert.equal(promoted.error, undefined);
		assert.equal(promoted.status, 1);
		assert.match(promoted.stderr, /interactive terminal confirmation/);

		const db = openDatabase(databasePath);
		try {
			const secondAccount = await provisionAdministrator(db, {
				username: 'operator.target',
				firstName: 'Second',
				lastName: 'Operator',
				email: 'second.operator@example.test',
				password: 'isolated second operator password!',
			});
			assert.equal(secondAccount.status, 201);
			const upgrade = promoteSuperAdministrator(db, 'operator.target', 'operator.target');
			assert.equal(upgrade.status, 200);
			const account = db.prepare('SELECT role, password_hash FROM users WHERE username_key = ?').get('operator.target');
			assert.equal(account.role, 'super_admin');
			assert.equal(await argon2.verify(account.password_hash, 'isolated second operator password!'), true);
			const audit = db.prepare(`SELECT actor_type, actor_user_id, actor_label, action
				FROM audit_logs WHERE action = 'account.super_admin.promoted'`).get();
			assert.deepEqual(audit, {
				actor_type: 'operator',
				actor_user_id: null,
				actor_label: 'trusted operator: promote-super-admin',
				action: 'account.super_admin.promoted',
			});
		} finally {
			db.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('session secrets are mandatory and production cookies are secure', async () => {
	const db = openDatabase(':memory:');
	const originalNodeEnv = process.env.NODE_ENV;
	try {
		await migrate(db);
		assert.throws(() => createApp(db, { sessionSecret: '' }), /SESSION_SECRET must be supplied/);
		process.env.NODE_ENV = 'production';
		const app = createApp(db, { sessionSecret });
		assert.deepEqual(app.get('sessionCookieOptions'), {
			httpOnly: true,
			sameSite: 'lax',
			secure: true,
			path: '/',
		});
	} finally {
		if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = originalNodeEnv;
		db.close();
	}
});

test('registration validation enforces documented boundaries without trimming passwords', () => {
	const base = validRegistration('boundary');
	const accepted = (patch) => validateRegistration({ ...base, ...patch });
	assert.equal(accepted({ username: 'abc' }).errors.length, 0);
	assert.equal(accepted({ username: 'a'.repeat(30) }).errors.length, 0);
	assert.ok(accepted({ username: 'ab' }).errors.length > 0);
	assert.ok(accepted({ username: 'a'.repeat(31) }).errors.length > 0);
	assert.ok(accepted({ username: 'abé' }).errors.length > 0);
	assert.equal(accepted({ firstName: 'n'.repeat(80) }).errors.length, 0);
	assert.ok(accepted({ firstName: 'n'.repeat(81) }).errors.length > 0);
	assert.equal(accepted({ email: `${'a'.repeat(241)}@example.test` }).errors.length, 0);
	assert.ok(accepted({ email: `${'a'.repeat(242)}@example.test` }).errors.length > 0);
	assert.equal(accepted({ password: 'p'.repeat(15) }).errors.length, 0);
	assert.equal(accepted({ password: 'p'.repeat(128) }).errors.length, 0);
	assert.ok(accepted({ password: 'p'.repeat(14) }).errors.length > 0);
	assert.ok(accepted({ password: 'p'.repeat(129) }).errors.length > 0);
	assert.equal(accepted({ password: '     1234567890' }).errors.length, 0);
});

test('legacy accounts can authenticate and complete missing profile information', async () => {
	const { db, baseUrl } = await startServer();
	const password = 'legacy account password!';
	const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
	db.prepare(`INSERT INTO users (
		username, username_key, first_name, last_name, email, email_key,
		password_hash, role, session_version, created_at, updated_at
	) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, 'regular', 0, NULL, NULL)`)
		.run('legacy.customer', 'legacy.customer', passwordHash);
	const client = createClient(baseUrl);
	await client.initializeCsrf();
	const login = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'legacy.customer', password },
	});
	assert.equal(login.response.status, 200);
	assert.equal(login.data.user.profileComplete, false);
	const completion = await client.request('/api/account', {
		method: 'PATCH',
		body: {
			username: 'legacy.customer',
			firstName: 'Legacy',
			lastName: 'Customer',
			email: 'legacy.customer@example.test',
			currentPassword: password,
		},
	});
	assert.equal(completion.response.status, 200);
	assert.equal(completion.data.user.profileComplete, true);
});

test('registration, authentication, own-profile updates, CSRF, logout, and private-field boundaries', async () => {
	const { baseUrl } = await startServer();
	const client = createClient(baseUrl);
	const csrfResponse = await client.initializeCsrf();
	const cookieExpiry = Date.parse(csrfResponse.response.headers.get('set-cookie').match(/Expires=([^;]+)/)[1]);
	assert.ok(cookieExpiry - Date.now() > 59 * 60 * 1000);
	assert.ok(cookieExpiry - Date.now() <= 60 * 60 * 1000 + 1000);
	assert.match(csrfResponse.response.headers.get('set-cookie'), /HttpOnly/);
	assert.match(csrfResponse.response.headers.get('set-cookie'), /SameSite=Lax/);
	assert.equal(csrfResponse.response.headers.get('access-control-allow-origin'), clientOrigin);
	assert.equal(csrfResponse.response.headers.get('access-control-allow-credentials'), 'true');

	const noCsrf = await client.request('/api/auth/register', {
		method: 'POST',
		body: validRegistration('no-csrf'),
		csrf: false,
	});
	assert.equal(noCsrf.response.status, 403);
	const invalidCsrf = await client.request('/api/auth/register', {
		method: 'POST',
		body: validRegistration('invalid-csrf'),
		csrfToken: 'invalid-csrf-token',
	});
	assert.equal(invalidCsrf.response.status, 403);
	const badOrigin = await client.request('/api/auth/register', {
		method: 'POST',
		body: validRegistration('bad-origin'),
		origin: 'https://unexpected.example',
	});
	assert.equal(badOrigin.response.status, 403);

	const roleAttempt = await client.request('/api/auth/register', {
		method: 'POST',
		body: { ...validRegistration('role'), role: 'administrator' },
	});
	assert.equal(roleAttempt.response.status, 422);
	const adminFlagAttempt = await client.request('/api/auth/register', {
		method: 'POST',
		body: { ...validRegistration('admin-flag'), admin: true },
	});
	assert.equal(adminFlagAttempt.response.status, 422);
	const registration = await client.request('/api/auth/register', { method: 'POST', body: validRegistration() });
	assert.equal(registration.response.status, 201);
	assert.equal(registration.data.user.role, 'regular');
	assert.equal(registration.data.user.profileComplete, true);
	assertNoSensitiveResponseFields(registration.data);
	assert.equal((await client.request('/api/auth/me')).data.user, null);

	const unknown = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'nobody', password: 'wrong password' },
	});
	const incorrect = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.one', password: 'not the correct password' },
	});
	assert.equal(unknown.response.status, 401);
	assert.deepEqual(unknown.data, incorrect.data);
	assertNoSensitiveResponseFields(unknown.data);

	const preLoginCookie = client.cookie;
	const preLoginToken = client.csrfToken;
	const login = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'CUSTOMER.ONE', password: validRegistration().password },
	});
	assert.equal(login.response.status, 200);
	assert.equal(login.data.user.role, 'regular');
	assertNoSensitiveResponseFields(login.data);
	assert.notEqual(client.cookie, preLoginCookie);
	assert.notEqual(client.csrfToken, preLoginToken);
	const ownAccount = await client.request('/api/account');
	assert.equal(ownAccount.response.status, 200);
	assert.deepEqual(Object.keys(ownAccount.data.user).sort(), ['email', 'firstName', 'id', 'lastName', 'profileComplete', 'role', 'username'].sort());
	assertNoSensitiveResponseFields(ownAccount.data);
	const invalidAuthenticatedCsrf = await client.request('/api/account', {
		method: 'PATCH',
		body: { firstName: 'Should Not Save' },
		csrfToken: 'invalid-csrf-token',
	});
	assert.equal(invalidAuthenticatedCsrf.response.status, 403);

	const wrongPasswordChange = await client.request('/api/account', {
		method: 'PATCH',
		body: { username: 'changed.name', firstName: 'Updated', lastName: 'Name', email: 'changed@example.test' },
	});
	assert.equal(wrongPasswordChange.response.status, 422);
	const badCurrentPassword = await client.request('/api/account', {
		method: 'PATCH',
		body: {
			username: 'changed.name',
			firstName: 'Updated',
			lastName: 'Name',
			email: 'changed@example.test',
			currentPassword: 'a different incorrect password',
		},
	});
	assert.equal(badCurrentPassword.response.status, 422);
	const nameOnly = await client.request('/api/account', {
		method: 'PATCH',
		body: { firstName: 'Updated', lastName: 'Name' },
	});
	assert.equal(nameOnly.response.status, 200);
	assert.equal(nameOnly.data.user.firstName, 'Updated');

	const usernameChange = await client.request('/api/account', {
		method: 'PATCH',
		body: {
			username: 'changed.name',
			firstName: 'Updated',
			lastName: 'Name',
			email: 'changed@example.test',
			currentPassword: validRegistration().password,
		},
	});
	assert.equal(usernameChange.response.status, 200);
	assert.equal(usernameChange.data.user.username, 'changed.name');
	assertNoSensitiveResponseFields(usernameChange.data);
	const escalation = await client.request('/api/account', {
		method: 'PATCH',
		body: { role: 'administrator', firstName: 'Updated' },
	});
	assert.equal(escalation.response.status, 422);
	const passwordEscalation = await client.request('/api/account/password', {
		method: 'PATCH',
		body: {
			currentPassword: validRegistration().password,
			newPassword: 'a different safe password!',
			role: 'administrator',
		},
	});
	assert.equal(passwordEscalation.response.status, 422);

	const logout = await client.request('/api/auth/logout', { method: 'POST', body: {} });
	assert.equal(logout.response.status, 200);
	assertNoSensitiveResponseFields(logout.data);
	assert.equal((await client.request('/api/account')).response.status, 401);

	const uniquenessServer = await startServer();
	const uniquenessClient = createClient(uniquenessServer.baseUrl);
	await uniquenessClient.initializeCsrf();
	const uniqueAccount = await uniquenessClient.request('/api/auth/register', { method: 'POST', body: validRegistration('unique') });
	assert.equal(uniqueAccount.response.status, 201);
	const duplicateUsername = await uniquenessClient.request('/api/auth/register', {
		method: 'POST',
		body: { ...validRegistration('different'), username: 'customer.unique' },
	});
	assert.equal(duplicateUsername.response.status, 409);
	const duplicateEmail = await uniquenessClient.request('/api/auth/register', {
		method: 'POST',
		body: { ...validRegistration('another'), email: 'CUSTOMER.UNIQUE@EXAMPLE.TEST' },
	});
	assert.equal(duplicateEmail.response.status, 409);
});

test('customers cannot read or modify another customer profile through direct API requests', async () => {
	const { baseUrl } = await startServer();
	const firstClient = createClient(baseUrl);
	await firstClient.initializeCsrf();
	const firstRegistration = await firstClient.request('/api/auth/register', {
		method: 'POST',
		body: validRegistration('privateone'),
	});
	const secondRegistration = await firstClient.request('/api/auth/register', {
		method: 'POST',
		body: validRegistration('privatetwo'),
	});
	assert.equal(firstRegistration.response.status, 201);
	assert.equal(secondRegistration.response.status, 201);

	const owner = createClient(baseUrl);
	await owner.initializeCsrf();
	await owner.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.privateone', password: validRegistration('privateone').password },
	});
	const ownProfile = await owner.request('/api/account');
	assert.equal(ownProfile.response.status, 200);
	assert.equal(ownProfile.data.user.id, firstRegistration.data.user.id);
	assert.equal(ownProfile.data.user.username, 'customer.privateone');
	assertNoSensitiveResponseFields(ownProfile.data);

	const directRead = await owner.request(`/api/account/${secondRegistration.data.user.id}`);
	assert.equal(directRead.response.status, 404);
	const directWrite = await owner.request('/api/account', {
		method: 'PATCH',
		body: {
			id: secondRegistration.data.user.id,
			firstName: 'Unauthorized',
		},
	});
	assert.equal(directWrite.response.status, 422);
	const unchangedOtherOwner = await owner.request('/api/account');
	assert.equal(unchangedOtherOwner.data.user.firstName, validRegistration('privateone').firstName);
	assert.equal(unchangedOtherOwner.data.user.id, firstRegistration.data.user.id);
});

test('Super Administrators manage customer roles and role/password changes revoke sessions', async () => {
	const { db, baseUrl } = await startServer();
	const admin = await provisionAdministrator(db, {
		username: 'bluemustangjosh',
		firstName: 'Root',
		lastName: 'Operator',
		email: 'root@example.test',
		password: 'administrator secure pass!',
	});
	assert.equal(admin.status, 201);
	assert.equal(promoteSuperAdministrator(db, 'bluemustangjosh', 'bluemustangjosh').status, 200);

	const customer = createClient(baseUrl);
	await customer.initializeCsrf();
	await customer.request('/api/auth/register', { method: 'POST', body: validRegistration('managed') });
	const customerLogin = await customer.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	});
	assert.equal(customerLogin.response.status, 200);
	assert.equal((await customer.request('/api/admin/accounts')).response.status, 403);
	assert.equal((await customer.request('/api/admin/accounts/1/role', {
		method: 'PATCH',
		body: { role: 'player' },
	})).response.status, 403);
	assert.equal((await customer.request('/api/admin/accounts/1/role', {
		method: 'PATCH',
		body: { role: 'regular' },
	})).response.status, 403);
	const otherCustomerSession = createClient(baseUrl);
	await otherCustomerSession.initializeCsrf();
	await otherCustomerSession.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	});

	const administrator = createClient(baseUrl);
	await administrator.initializeCsrf();
	assert.equal((await administrator.request('/api/admin/accounts')).response.status, 401);
	assert.equal((await administrator.request('/api/admin/accounts/1/role', {
		method: 'PATCH',
		body: { role: 'player' },
	})).response.status, 401);
	await administrator.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'bluemustangjosh', password: 'administrator secure pass!' },
	});
	const list = await administrator.request('/api/admin/accounts');
	assert.equal(list.response.status, 200);
	assertNoSensitiveResponseFields(list.data);
	assert.deepEqual(list.data.accounts.find((account) => account.username === 'customer.managed'), {
		id: list.data.accounts.find((account) => account.username === 'customer.managed').id,
		username: 'customer.managed',
		firstName: 'First',
		lastName: 'Customer',
		role: 'regular',
	});
	assert.equal(Object.hasOwn(list.data.accounts[0], 'email'), false);

	const targetId = list.data.accounts.find((account) => account.username === 'customer.managed').id;
	const grantAdmin = await administrator.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'administrator' },
	});
	assert.equal(grantAdmin.response.status, 200);
	assert.equal(grantAdmin.data.account.role, 'administrator');
	const employeeList = await administrator.request('/api/admin/employees');
	assert.equal(employeeList.response.status, 200);
	assert.deepEqual(employeeList.data.employees.find((employee) => employee.id === targetId).permissions, []);
	assert.equal((await customer.request('/api/account')).response.status, 401);
	const demoteEmployee = await administrator.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'regular' },
	});
	assert.equal(demoteEmployee.response.status, 200);
	const promoted = await administrator.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'player' },
	});
	assert.equal(promoted.response.status, 200);
	assert.equal(promoted.data.account.role, 'player');
	assert.equal((await customer.request('/api/account')).response.status, 401);
	assert.equal((await otherCustomerSession.request('/api/account')).response.status, 401);

	const changeAdminRole = await administrator.request(`/api/admin/accounts/${admin.account.id}/role`, {
		method: 'PATCH',
		body: { role: 'regular' },
	});
	assert.equal(changeAdminRole.response.status, 403);
	await customer.initializeCsrf();
	const playerLogin = await customer.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	});
	assert.equal(playerLogin.data.user.role, 'player');
	assert.equal((await customer.request('/api/admin/accounts')).response.status, 403);
	assert.equal((await customer.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'regular' },
	})).response.status, 403);
	assert.equal((await customer.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'player' },
	})).response.status, 403);
	const demoted = await administrator.request(`/api/admin/accounts/${targetId}/role`, {
		method: 'PATCH',
		body: { role: 'regular' },
	});
	assert.equal(demoted.response.status, 200);
	assert.equal(demoted.data.account.role, 'regular');
	assert.equal((await customer.request('/api/account')).response.status, 401);
	await customer.initializeCsrf();
	const regularLogin = await customer.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	});
	assert.equal(regularLogin.data.user.role, 'regular');

	const parallelSession = createClient(baseUrl);
	await parallelSession.initializeCsrf();
	await parallelSession.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	});
	const passwordChanged = await customer.request('/api/account/password', {
		method: 'PATCH',
		body: {
			currentPassword: validRegistration('managed').password,
			newPassword: 'new secure customer password!',
		},
	});
	assert.equal(passwordChanged.response.status, 200);
	assert.equal((await parallelSession.request('/api/account')).response.status, 401);
	await customer.initializeCsrf();
	assert.equal((await customer.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: validRegistration('managed').password },
	})).response.status, 401);

	const newLogin = await customer.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.managed', password: 'new secure customer password!' },
	});
	assert.equal(newLogin.response.status, 200);

	const recovered = await recoverSuperAdministrator(db, 'bluemustangjosh', 'replacement administrator secure password!');
	assert.equal(recovered.status, 200);
	const recoveredHash = db.prepare('SELECT password_hash FROM users WHERE username_key = ?').get('bluemustangjosh').password_hash;
	assert.match(recoveredHash, /^\$argon2id\$/);
	assert.equal(await argon2.verify(recoveredHash, 'replacement administrator secure password!'), true);
	assert.deepEqual(db.prepare(`SELECT actor_type, actor_user_id, action, after_json
		FROM audit_logs WHERE action = 'account.super_admin.password.recovered'`).get(), {
		actor_type: 'operator',
		actor_user_id: null,
		action: 'account.super_admin.password.recovered',
		after_json: '{"passwordReset":true,"sessionsInvalidated":true}',
	});
	assert.equal((await administrator.request('/api/admin/accounts')).response.status, 401);
});

test('SQLite sessions persist, handle concurrent access, expire, and are cleaned up', async () => {
	const db = openDatabase(':memory:');
	try {
		await migrate(db);
		const firstStore = new SQLiteSessionStore(db);
		const sessionData = { cookie: { expires: new Date(Date.now() + 60_000).toISOString() }, userId: 7 };
		await new Promise((resolve, reject) => firstStore.set('persisted-sid', sessionData, (error) => error ? reject(error) : resolve()));
		const secondStore = new SQLiteSessionStore(db);
		const persisted = await new Promise((resolve, reject) => secondStore.get('persisted-sid', (error, value) => error ? reject(error) : resolve(value)));
		assert.equal(persisted.userId, 7);

		const concurrentSessionIds = Array.from({ length: 12 }, (_, index) => `concurrent-sid-${index}`);
		await Promise.all(concurrentSessionIds.map((sid, marker) => new Promise((resolve, reject) => {
			firstStore.set(sid, {
				cookie: { expires: new Date(Date.now() + 60_000).toISOString() },
				marker,
			}, (error) => error ? reject(error) : resolve());
		})));
		const concurrentSessions = await Promise.all(concurrentSessionIds.map((sid) => new Promise((resolve, reject) => {
			secondStore.get(sid, (error, value) => error ? reject(error) : resolve(value));
		})));
		assert.deepEqual(concurrentSessions.map((session) => session.marker), Array.from({ length: 12 }, (_, index) => index));

		await new Promise((resolve, reject) => firstStore.set('expired-sid', {
			cookie: { expires: new Date(Date.now() - 1000).toISOString() },
		}, (error) => error ? reject(error) : resolve()));
		assert.equal(await new Promise((resolve, reject) => secondStore.get('expired-sid', (error, value) => error ? reject(error) : resolve(value))), null);
		await new Promise((resolve, reject) => firstStore.set('cleanup-sid', {
			cookie: { expires: new Date(Date.now() - 1000).toISOString() },
		}, (error) => error ? reject(error) : resolve()));
		assert.equal(secondStore.cleanupExpired(), 1);
		assert.equal(db.prepare('SELECT 1 FROM sessions WHERE sid = ?').get('cleanup-sid'), undefined);
	} finally {
		db.close();
	}
});

test('authenticated sessions enforce inactivity and absolute lifetimes', async () => {
	const { db, baseUrl } = await startServer();
	const client = createClient(baseUrl);
	await client.initializeCsrf();
	await client.request('/api/auth/register', { method: 'POST', body: validRegistration('expiry') });
	await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.expiry', password: validRegistration('expiry').password },
	});

	const signedCookie = decodeURIComponent(client.cookie.split('=', 2)[1]);
	const sessionId = signedCookie.slice(2, signedCookie.lastIndexOf('.'));
	const sessionRow = db.prepare('SELECT sess FROM sessions WHERE sid = ?').get(sessionId);
	assert.ok(sessionRow);
	const sessionData = JSON.parse(sessionRow.sess);
	sessionData.authenticatedAt = Date.now() - 24 * 60 * 60 * 1000;
	db.prepare('UPDATE sessions SET sess = ? WHERE sid = ?').run(JSON.stringify(sessionData), sessionId);
	assert.equal((await client.request('/api/account')).response.status, 401);

	await client.initializeCsrf();
	await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'customer.expiry', password: validRegistration('expiry').password },
	});
	const nextCookie = decodeURIComponent(client.cookie.split('=', 2)[1]);
	const nextSessionId = nextCookie.slice(2, nextCookie.lastIndexOf('.'));
	db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?').run(Date.now() - 1, nextSessionId);
	assert.equal((await client.request('/api/account')).response.status, 401);
});

test('registration and login rate limits enforce the approved thresholds', async () => {
	const registrationServer = await startServer();
	const registrationClient = createClient(registrationServer.baseUrl);
	await registrationClient.initializeCsrf();
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const response = await registrationClient.request('/api/auth/register', {
			method: 'POST',
			body: { username: 'x' },
		});
		assert.equal(response.response.status, 422);
	}
	assert.equal((await registrationClient.request('/api/auth/register', {
		method: 'POST',
		body: { username: 'x' },
	})).response.status, 429);

	const accountLimitServer = await startServer();
	const accountLimitClient = createClient(accountLimitServer.baseUrl);
	await accountLimitClient.initializeCsrf();
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const response = await accountLimitClient.request('/api/auth/login', {
			method: 'POST',
			body: { username: 'limited.user', password: 'wrong password' },
		});
		assert.equal(response.response.status, 401);
	}
	assert.equal((await accountLimitClient.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'limited.user', password: 'wrong password' },
	})).response.status, 429);

	const overallLimitServer = await startServer();
	const overallLimitClient = createClient(overallLimitServer.baseUrl);
	await overallLimitClient.initializeCsrf();
	for (let attempt = 0; attempt < 50; attempt += 1) {
		const response = await overallLimitClient.request('/api/auth/login', {
			method: 'POST',
			body: { username: `guess${String(attempt).padStart(3, '0')}`, password: 'wrong password' },
		});
		assert.equal(response.response.status, 401);
	}
	assert.equal((await overallLimitClient.request('/api/auth/login', {
		method: 'POST',
		body: { username: 'last.guess', password: 'wrong password' },
	})).response.status, 429);
});
