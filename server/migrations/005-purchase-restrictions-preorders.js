export const version = 5;

export function up(db) {
	db.exec(`
		ALTER TABLE products ADD COLUMN regular_limit_enabled INTEGER NOT NULL DEFAULT 0
			CHECK (regular_limit_enabled IN (0, 1));
		ALTER TABLE products ADD COLUMN regular_limit_units INTEGER
			CHECK (regular_limit_units IS NULL OR (typeof(regular_limit_units) = 'integer' AND regular_limit_units > 0));
		ALTER TABLE products ADD COLUMN player_limit_enabled INTEGER NOT NULL DEFAULT 0
			CHECK (player_limit_enabled IN (0, 1));
		ALTER TABLE products ADD COLUMN player_limit_units INTEGER
			CHECK (player_limit_units IS NULL OR (typeof(player_limit_units) = 'integer' AND player_limit_units > 0));
		ALTER TABLE products ADD COLUMN purchase_limit_period TEXT NOT NULL DEFAULT 'release'
			CHECK (purchase_limit_period IN ('release', 'lifetime', 'daily', 'weekly', 'monthly'));
		ALTER TABLE products ADD COLUMN preorders_enabled INTEGER NOT NULL DEFAULT 0
			CHECK (preorders_enabled IN (0, 1));
		ALTER TABLE products ADD COLUMN preorders_players_only INTEGER NOT NULL DEFAULT 0
			CHECK (preorders_players_only IN (0, 1));
		ALTER TABLE products ADD COLUMN release_date TEXT
			CHECK (release_date IS NULL OR (length(release_date) = 10 AND date(release_date) = release_date));
		ALTER TABLE products ADD COLUMN planned_allocation INTEGER
			CHECK (planned_allocation IS NULL OR (typeof(planned_allocation) = 'integer' AND planned_allocation >= 0));
		ALTER TABLE products ADD COLUMN preorder_allocation INTEGER
			CHECK (preorder_allocation IS NULL OR (typeof(preorder_allocation) = 'integer' AND preorder_allocation >= 0));
		CREATE TABLE committed_purchases (
			id INTEGER PRIMARY KEY,
			source_transaction_id TEXT NOT NULL UNIQUE CHECK (length(trim(source_transaction_id)) > 0),
			account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
			product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
			purchase_type TEXT NOT NULL CHECK (purchase_type IN ('preorder', 'release_day')),
			quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
			committed_at TEXT NOT NULL
		);
		CREATE INDEX committed_purchases_account_product_idx
			ON committed_purchases (account_id, product_id, committed_at);
		CREATE INDEX committed_purchases_product_type_idx
			ON committed_purchases (product_id, purchase_type, committed_at);
		CREATE TRIGGER committed_purchases_no_update BEFORE UPDATE ON committed_purchases
		BEGIN SELECT RAISE(ABORT, 'Committed purchase records are immutable'); END;
		CREATE TRIGGER committed_purchases_no_delete BEFORE DELETE ON committed_purchases
		BEGIN SELECT RAISE(ABORT, 'Committed purchase records are immutable'); END;
		CREATE TRIGGER products_purchase_settings_insert_guard BEFORE INSERT ON products
		WHEN (NEW.regular_limit_enabled = 1 AND NEW.regular_limit_units IS NULL)
			OR (NEW.regular_limit_enabled = 0 AND NEW.regular_limit_units IS NOT NULL)
			OR (NEW.player_limit_enabled = 1 AND NEW.player_limit_units IS NULL)
			OR (NEW.player_limit_enabled = 0 AND NEW.player_limit_units IS NOT NULL)
			OR (NEW.preorders_enabled = 1 AND (NEW.release_date IS NULL OR NEW.planned_allocation IS NULL OR NEW.preorder_allocation IS NULL OR NEW.preorder_allocation > NEW.planned_allocation))
			OR (NEW.preorders_enabled = 0 AND (NEW.preorders_players_only != 0 OR NEW.planned_allocation IS NOT NULL OR NEW.preorder_allocation IS NOT NULL))
		BEGIN SELECT RAISE(ABORT, 'Invalid purchase restriction or preorder settings'); END;
		CREATE TRIGGER products_purchase_settings_update_guard BEFORE UPDATE OF
			regular_limit_enabled, regular_limit_units, player_limit_enabled, player_limit_units,
			purchase_limit_period, preorders_enabled, preorders_players_only, release_date,
			planned_allocation, preorder_allocation ON products
		WHEN (NEW.regular_limit_enabled = 1 AND NEW.regular_limit_units IS NULL)
			OR (NEW.regular_limit_enabled = 0 AND NEW.regular_limit_units IS NOT NULL)
			OR (NEW.player_limit_enabled = 1 AND NEW.player_limit_units IS NULL)
			OR (NEW.player_limit_enabled = 0 AND NEW.player_limit_units IS NOT NULL)
			OR (NEW.preorders_enabled = 1 AND (NEW.release_date IS NULL OR NEW.planned_allocation IS NULL OR NEW.preorder_allocation IS NULL OR NEW.preorder_allocation > NEW.planned_allocation))
			OR (NEW.preorders_enabled = 0 AND (NEW.preorders_players_only != 0 OR NEW.planned_allocation IS NOT NULL OR NEW.preorder_allocation IS NOT NULL))
		BEGIN SELECT RAISE(ABORT, 'Invalid purchase restriction or preorder settings'); END;
	`);
	db.prepare("UPDATE permissions SET description = 'Configure per-product customer purchase limits' WHERE permission_key = 'preorders.limits.set'").run();
}
