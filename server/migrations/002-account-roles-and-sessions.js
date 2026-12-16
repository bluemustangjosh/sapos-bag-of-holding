import { normalizeEmail, normalizeUsername } from '../user.js';

export const version = 2;

function columnsFor(db, table) {
	return new Set(db.pragma(`table_info(${table})`).map((column) => column.name));
}

function collectUniqueKeys(rows, keyForRow, label) {
	const seen = new Set();
	const values = [];
	for (const row of rows) {
		const key = keyForRow(row);
		if (key === null) {
			values.push(null);
			continue;
		}
		if (!key) throw new Error(`Migration 002 cannot continue: an existing ${label} has no canonical value.`);
		if (seen.has(key)) throw new Error(`Migration 002 cannot continue: duplicate canonical ${label}.`);
		seen.add(key);
		values.push(key);
	}
	return values;
}

export function up(db) {
	const oldColumns = columnsFor(db, 'users');
	for (const column of ['id', 'username', 'password_hash', 'admin']) {
		if (!oldColumns.has(column)) throw new Error(`Migration 002 requires the existing users.${column} column.`);
	}
	const oldRows = db.prepare('SELECT * FROM users ORDER BY id').all();
	const usernameKeys = collectUniqueKeys(oldRows, (row) => normalizeUsername(row.username), 'username');
	const emailKeys = collectUniqueKeys(
		oldRows,
		(row) => typeof row.email === 'string' && row.email.trim() ? normalizeEmail(row.email) : null,
		'email',
	);

	db.exec(`
		ALTER TABLE users RENAME TO users_before_migration_002;
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL COLLATE NOCASE,
			username_key TEXT NOT NULL UNIQUE,
			first_name TEXT CHECK (first_name IS NULL OR length(trim(first_name)) BETWEEN 1 AND 80),
			last_name TEXT CHECK (last_name IS NULL OR length(trim(last_name)) BETWEEN 1 AND 80),
			email TEXT,
			email_key TEXT UNIQUE,
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL CHECK (role IN ('regular', 'player', 'administrator')),
			session_version INTEGER NOT NULL DEFAULT 0 CHECK (typeof(session_version) = 'integer' AND session_version >= 0),
			created_at TEXT,
			updated_at TEXT
		);
	`);

	const insert = db.prepare(`
		INSERT INTO users (
			id, username, username_key, first_name, last_name, email, email_key,
			password_hash, role, session_version, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
	`);
	for (let index = 0; index < oldRows.length; index += 1) {
		const row = oldRows[index];
		insert.run(
			row.id,
			row.username,
			usernameKeys[index],
			oldColumns.has('first_name') ? row.first_name : null,
			oldColumns.has('last_name') ? row.last_name : null,
			oldColumns.has('email') ? row.email : null,
			emailKeys[index],
			row.password_hash,
			row.admin === 1 ? 'administrator' : 'regular',
			oldColumns.has('created_at') ? row.created_at : null,
			oldColumns.has('updated_at') ? row.updated_at : null,
		);
	}

	db.exec(`
		DROP TABLE users_before_migration_002;
		CREATE TABLE sessions (
			sid TEXT PRIMARY KEY,
			sess TEXT NOT NULL,
			expires INTEGER NOT NULL
		);
		CREATE INDEX sessions_expires_idx ON sessions (expires);
	`);
}
