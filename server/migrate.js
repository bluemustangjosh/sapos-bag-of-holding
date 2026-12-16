import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import Database from 'better-sqlite3';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const databaseFile = process.env.DB_FILE || path.join(serverDir, 'catalog.sqlite');

export function openDatabase(file = databaseFile) {
	const db = new Database(file);
	db.pragma('foreign_keys = ON');
	return db;
}

export function applyMigration(db, migration) {
	const apply = db.transaction(() => {
		migration.up(db);
		db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(migration.version);
	});
	apply.immediate();
}

export async function migrate(db) {
	db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	)`);
	const files = (await readdir(path.join(serverDir, 'migrations'))).filter((file) => /^\d{3}-.+\.js$/.test(file)).sort();
	for (const file of files) {
		const migration = await import(new URL(`./migrations/${file}`, import.meta.url));
		const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(migration.version);
		if (applied) continue;
		applyMigration(db, migration);
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const db = openDatabase();
	try {
		await migrate(db);
		console.log('Database migrations are up to date.');
	} finally {
		db.close();
	}
}
