import { permissionDefinitions } from '../user.js';

export const version = 3;

function columnsFor(db, table) {
	return new Set(db.pragma(`table_info(${table})`).map((column) => column.name));
}

export function up(db) {
	const oldColumns = columnsFor(db, 'users');
	const requiredColumns = [
		'id', 'username', 'username_key', 'first_name', 'last_name', 'email',
		'email_key', 'password_hash', 'role', 'session_version', 'created_at', 'updated_at',
	];
	for (const column of requiredColumns) {
		if (!oldColumns.has(column)) {
			throw new Error(`Migration 003 requires the existing users.${column} column.`);
		}
	}

	const users = db.prepare(`SELECT ${requiredColumns.join(', ')} FROM users ORDER BY id`).all();
	for (const user of users) {
		if (!['regular', 'player', 'administrator'].includes(user.role)) {
			throw new Error(`Migration 003 cannot preserve unsupported role for user ${user.id}.`);
		}
	}

	db.exec(`
		ALTER TABLE users RENAME TO users_before_migration_003;
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL COLLATE NOCASE,
			username_key TEXT NOT NULL UNIQUE,
			first_name TEXT CHECK (first_name IS NULL OR length(trim(first_name)) BETWEEN 1 AND 80),
			last_name TEXT CHECK (last_name IS NULL OR length(trim(last_name)) BETWEEN 1 AND 80),
			email TEXT,
			email_key TEXT UNIQUE,
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL CHECK (role IN ('regular', 'player', 'administrator', 'owner', 'super_admin')),
			session_version INTEGER NOT NULL DEFAULT 0 CHECK (typeof(session_version) = 'integer' AND session_version >= 0),
			created_at TEXT,
			updated_at TEXT
		);
	`);

	const insertUser = db.prepare(`INSERT INTO users (
		id, username, username_key, first_name, last_name, email, email_key,
		password_hash, role, session_version, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
	for (const user of users) {
		insertUser.run(
			user.id,
			user.username,
			user.username_key,
			user.first_name,
			user.last_name,
			user.email,
			user.email_key,
			user.password_hash,
			user.role,
			user.session_version,
			user.created_at,
			user.updated_at,
		);
	}
	db.exec('DROP TABLE users_before_migration_003');

	db.exec(`
		CREATE TABLE permissions (
			permission_key TEXT PRIMARY KEY,
			category TEXT NOT NULL CHECK (category IN (
				'inventory', 'pricing', 'customers', 'orders_preorders', 'financial', 'super_admin'
			)),
			description TEXT NOT NULL CHECK (length(trim(description)) > 0),
			introduced_in_milestone TEXT NOT NULL
		);

		CREATE TABLE user_permissions (
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
			permission_key TEXT NOT NULL REFERENCES permissions(permission_key) ON DELETE RESTRICT,
			granted_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
			granted_at TEXT NOT NULL,
			PRIMARY KEY (user_id, permission_key)
		);
		CREATE INDEX user_permissions_permission_idx ON user_permissions (permission_key);

		CREATE TABLE audit_logs (
			id INTEGER PRIMARY KEY,
			actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'operator')),
			actor_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
			actor_label TEXT NOT NULL CHECK (length(trim(actor_label)) > 0),
			target_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
			action TEXT NOT NULL CHECK (length(trim(action)) > 0),
			before_json TEXT,
			after_json TEXT,
			request_id TEXT,
			created_at TEXT NOT NULL,
			CHECK (
				(actor_type = 'user' AND actor_user_id IS NOT NULL)
				OR (actor_type = 'operator' AND actor_user_id IS NULL)
			)
		);
		CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC, id DESC);
		CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, id DESC);
		CREATE INDEX audit_logs_target_idx ON audit_logs (target_user_id, id DESC);

		CREATE TRIGGER user_permissions_validate_insert
		BEFORE INSERT ON user_permissions
		WHEN COALESCE((SELECT role FROM users WHERE id = NEW.user_id), '') != 'administrator'
			OR COALESCE((SELECT role FROM users WHERE id = NEW.granted_by), '') NOT IN ('owner', 'super_admin')
			OR COALESCE((SELECT category FROM permissions WHERE permission_key = NEW.permission_key), '') = 'super_admin'
		BEGIN
			SELECT RAISE(ABORT, 'Invalid employee permission grant');
		END;

		CREATE TRIGGER user_permissions_validate_update
		BEFORE UPDATE ON user_permissions
		WHEN COALESCE((SELECT role FROM users WHERE id = NEW.user_id), '') != 'administrator'
			OR COALESCE((SELECT role FROM users WHERE id = NEW.granted_by), '') NOT IN ('owner', 'super_admin')
			OR COALESCE((SELECT category FROM permissions WHERE permission_key = NEW.permission_key), '') = 'super_admin'
		BEGIN
			SELECT RAISE(ABORT, 'Invalid employee permission grant');
		END;

		CREATE TRIGGER user_permissions_clear_on_demotion
		AFTER UPDATE OF role ON users
		WHEN OLD.role = 'administrator' AND NEW.role != 'administrator'
		BEGIN
			DELETE FROM user_permissions WHERE user_id = OLD.id;
		END;

		CREATE TRIGGER audit_logs_no_update
		BEFORE UPDATE ON audit_logs
		BEGIN
			SELECT RAISE(ABORT, 'Audit records are immutable');
		END;

		CREATE TRIGGER audit_logs_no_delete
		BEFORE DELETE ON audit_logs
		BEGIN
			SELECT RAISE(ABORT, 'Audit records are immutable');
		END;
	`);

	const insertPermission = db.prepare(`INSERT INTO permissions (
		permission_key, category, description, introduced_in_milestone
	) VALUES (?, ?, ?, ?)`);
	for (const permission of permissionDefinitions) {
		insertPermission.run(
			permission.key,
			permission.category,
			permission.description,
			permission.introducedInMilestone,
		);
	}
}
