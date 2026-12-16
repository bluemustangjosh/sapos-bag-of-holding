export const version = 4;

function columnsFor(db, table) {
	return new Set(db.pragma(`table_info(${table})`).map((column) => column.name));
}

export function up(db) {
	const productColumns = columnsFor(db, 'products');
	const required = ['id', 'name', 'description', 'category_id', 'price_cents', 'inventory_quantity', 'image_url', 'created_at', 'updated_at'];
	for (const column of required) {
		if (!productColumns.has(column)) throw new Error(`Migration 004 requires products.${column}.`);
	}
	const products = db.prepare(`SELECT ${required.join(', ')} FROM products ORDER BY id`).all();
	const categories = db.prepare('SELECT id, name FROM categories ORDER BY id').all();
	for (const product of products) {
		if (!categories.some(({ id }) => id === product.category_id)) throw new Error(`Migration 004 found an invalid category reference on product ${product.id}.`);
	}

	db.exec(`
		DROP TRIGGER IF EXISTS audit_logs_no_update;
		DROP TRIGGER IF EXISTS audit_logs_no_delete;
		DROP INDEX IF EXISTS audit_logs_created_at_idx;
		DROP INDEX IF EXISTS audit_logs_actor_idx;
		DROP INDEX IF EXISTS audit_logs_target_idx;
		ALTER TABLE audit_logs RENAME TO audit_logs_before_migration_004;
		ALTER TABLE products RENAME TO products_before_migration_004;
		CREATE TABLE products (
			id INTEGER PRIMARY KEY,
			sku TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (
				length(sku) BETWEEN 1 AND 64 AND sku GLOB '[A-Za-z0-9]*'
				AND sku NOT GLOB '*[^A-Za-z0-9._-]*'
			),
			name TEXT NOT NULL CHECK (length(trim(name)) > 0),
			description TEXT NOT NULL CHECK (length(trim(description)) > 0),
			category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
			price_cents INTEGER CHECK (price_cents IS NULL OR (typeof(price_cents) = 'integer' AND price_cents >= 0)),
			player_price_cents INTEGER CHECK (player_price_cents IS NULL OR (typeof(player_price_cents) = 'integer' AND player_price_cents >= 0)),
			inventory_quantity INTEGER NOT NULL DEFAULT 0 CHECK (typeof(inventory_quantity) = 'integer' AND inventory_quantity >= 0),
			low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (typeof(low_stock_threshold) = 'integer' AND low_stock_threshold >= 0),
			status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
			image_url TEXT,
			image_storage_key TEXT UNIQUE,
			image_mime_type TEXT CHECK (image_mime_type IS NULL OR image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
			image_size_bytes INTEGER CHECK (image_size_bytes IS NULL OR (typeof(image_size_bytes) = 'integer' AND image_size_bytes BETWEEN 1 AND 5242880)),
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			CHECK (status != 'active' OR price_cents IS NOT NULL),
			CHECK ((image_storage_key IS NULL AND image_mime_type IS NULL AND image_size_bytes IS NULL)
				OR (image_storage_key IS NOT NULL AND image_mime_type IS NOT NULL AND image_size_bytes IS NOT NULL AND image_url IS NULL))
		);
	`);
	const insertProduct = db.prepare(`INSERT INTO products (
		id, sku, name, description, category_id, price_cents, player_price_cents,
		inventory_quantity, low_stock_threshold, status, image_url,
		image_storage_key, image_mime_type, image_size_bytes, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 5, 'active', ?, NULL, NULL, NULL, ?, ?)`);
	for (const product of products) {
		insertProduct.run(product.id, `LEGACY-${product.id}`, product.name, product.description,
			product.category_id, product.price_cents, product.inventory_quantity, product.image_url,
			product.created_at, product.updated_at);
	}
	db.exec('DROP TABLE products_before_migration_004');
	db.exec(`
		CREATE INDEX products_name_idx ON products (name COLLATE NOCASE);
		CREATE INDEX products_category_idx ON products (category_id);
		CREATE INDEX products_status_idx ON products (status);
		CREATE INDEX products_inventory_idx ON products (inventory_quantity, low_stock_threshold);

		CREATE TABLE inventory_adjustments (
			id INTEGER PRIMARY KEY,
			product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
			previous_quantity INTEGER NOT NULL CHECK (typeof(previous_quantity) = 'integer' AND previous_quantity >= 0),
			adjustment_amount INTEGER NOT NULL CHECK (typeof(adjustment_amount) = 'integer' AND adjustment_amount != 0),
			resulting_quantity INTEGER NOT NULL CHECK (typeof(resulting_quantity) = 'integer' AND resulting_quantity >= 0),
			reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
			actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
			created_at TEXT NOT NULL,
			CHECK (previous_quantity + adjustment_amount = resulting_quantity)
		);
		CREATE INDEX inventory_adjustments_product_idx ON inventory_adjustments (product_id, created_at DESC);
		CREATE INDEX inventory_adjustments_actor_idx ON inventory_adjustments (actor_user_id, created_at DESC);
		CREATE TRIGGER inventory_adjustments_no_update BEFORE UPDATE ON inventory_adjustments
		BEGIN SELECT RAISE(ABORT, 'Inventory adjustment records are immutable'); END;
		CREATE TRIGGER inventory_adjustments_no_delete BEFORE DELETE ON inventory_adjustments
		BEGIN SELECT RAISE(ABORT, 'Inventory adjustment records are immutable'); END;

		CREATE TABLE audit_logs (
			id INTEGER PRIMARY KEY,
			actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'operator')),
			actor_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
			actor_label TEXT NOT NULL CHECK (length(trim(actor_label)) > 0),
			target_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
			target_product_id INTEGER REFERENCES products(id) ON DELETE RESTRICT,
			target_category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
			action TEXT NOT NULL CHECK (length(trim(action)) > 0),
			before_json TEXT,
			after_json TEXT,
			request_id TEXT,
			created_at TEXT NOT NULL,
			CHECK ((actor_type = 'user' AND actor_user_id IS NOT NULL) OR (actor_type = 'operator' AND actor_user_id IS NULL))
		);
		CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC, id DESC);
		CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, id DESC);
		CREATE INDEX audit_logs_target_idx ON audit_logs (target_user_id, id DESC);
		CREATE INDEX audit_logs_product_idx ON audit_logs (target_product_id, id DESC);
		CREATE INDEX audit_logs_category_idx ON audit_logs (target_category_id, id DESC);
	`);
	const oldAuditColumns = columnsFor(db, 'audit_logs_before_migration_004');
	const auditRows = db.prepare('SELECT * FROM audit_logs_before_migration_004 ORDER BY id').all();
	const insertAudit = db.prepare(`INSERT INTO audit_logs (
		id, actor_type, actor_user_id, actor_label, target_user_id, target_product_id,
		target_category_id, action, before_json, after_json, request_id, created_at
	) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`);
	for (const row of auditRows) {
		if (!oldAuditColumns.has('request_id')) row.request_id = null;
		insertAudit.run(row.id, row.actor_type, row.actor_user_id, row.actor_label,
			row.target_user_id, row.action, row.before_json, row.after_json, row.request_id, row.created_at);
	}
	db.exec(`
		DROP TABLE audit_logs_before_migration_004;
		CREATE TRIGGER audit_logs_target_insert_guard BEFORE INSERT ON audit_logs
		WHEN (NEW.target_user_id IS NOT NULL) + (NEW.target_product_id IS NOT NULL) + (NEW.target_category_id IS NOT NULL) > 1
		BEGIN SELECT RAISE(ABORT, 'Audit event may target only one entity'); END;
		CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
		BEGIN SELECT RAISE(ABORT, 'Audit records are immutable'); END;
		CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
		BEGIN SELECT RAISE(ABORT, 'Audit records are immutable'); END;
	`);
	db.prepare("UPDATE permissions SET description = 'Archive products (no permanent deletion)' WHERE permission_key = 'inventory.products.delete'").run();
}
