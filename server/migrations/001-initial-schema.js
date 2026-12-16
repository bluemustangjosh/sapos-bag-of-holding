export const version = 1;

export function up(db) {
	db.exec(`
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL COLLATE NOCASE UNIQUE,
			password_hash TEXT NOT NULL,
			admin INTEGER NOT NULL CHECK (admin IN (0, 1))
		);

		CREATE TABLE categories (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0)
		);

		CREATE TABLE products (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL CHECK (length(trim(name)) > 0),
			description TEXT NOT NULL CHECK (length(trim(description)) > 0),
			category_id INTEGER NOT NULL REFERENCES categories(id),
			price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents >= 0),
			inventory_quantity INTEGER NOT NULL CHECK (typeof(inventory_quantity) = 'integer' AND inventory_quantity >= 0),
			image_url TEXT,
			created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		);
	`);
}
