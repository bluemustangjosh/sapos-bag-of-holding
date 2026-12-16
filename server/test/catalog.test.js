import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.js';
import { adjustInventory, changeProductStatus, createCategory, createProduct, getInventoryDashboard, getInventoryHistory, getProduct, getProducts, updateCategory, updateProduct } from '../db.js';
import { applyMigration, migrate, openDatabase } from '../migrate.js';
import { seed } from '../seed.js';
import { updateEmployeePermissions } from '../user.js';
import * as initialMigration from '../migrations/001-initial-schema.js';
import * as accountMigration from '../migrations/002-account-roles-and-sessions.js';
import * as managementMigration from '../migrations/003-management-permissions-audit.js';
import * as inventoryMigration from '../migrations/004-inventory-player-pricing.js';
import * as purchaseMigration from '../migrations/005-purchase-restrictions-preorders.js';
import * as releaseDateMigration from '../migrations/006-release-date-guards.js';

let directory;
let db;
let baseUrl;
let server;

before(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'sapos-catalog-'));
	db = openDatabase(path.join(directory, 'catalog.sqlite'));
	await migrate(db);
	seed(db);
	server = createApp(db, { sessionSecret: randomBytes(32).toString('base64url') }).listen(0, '127.0.0.1');
	await new Promise((resolve, reject) => {
		server.once('listening', resolve);
		server.once('error', reject);
	});
	baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
	if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	if (db?.open) db.close();
	if (directory) await rm(directory, { recursive: true, force: true });
});

test('migrations initialize constrained schema with foreign keys enabled', async () => {
	assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
	assert.deepEqual(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }]);
	const seededProduct = db.prepare('SELECT * FROM products WHERE id = 1').get();
	assert.equal(seededProduct.player_limit_enabled, 0);
	assert.equal(seededProduct.regular_limit_enabled, 0);
	assert.equal(seededProduct.preorders_enabled, 0);
	assert.equal(seededProduct.planned_allocation, null);
	assert.equal(db.prepare('SELECT COUNT(*) AS count FROM products').get().count, 5);
	await migrate(db);
	assert.deepEqual(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }]);
	assert.throws(() => db.prepare(`INSERT INTO products
		(sku, name, description, category_id, price_cents, inventory_quantity, created_at, updated_at)
		VALUES ('TEST-1', 'Bad', 'Invalid category', 9999, 10, 1, 'now', 'now')`).run(), /FOREIGN KEY/);
	assert.throws(() => db.prepare(`INSERT INTO products
		(sku, name, description, category_id, price_cents, inventory_quantity, created_at, updated_at)
		VALUES ('TEST-2', 'Bad', 'Negative price', 1, -1, 1, 'now', 'now')`).run(), /CHECK/);
	assert.throws(() => db.prepare(`INSERT INTO products
		(sku, name, description, category_id, price_cents, inventory_quantity, created_at, updated_at)
		VALUES ('TEST-3', 'Bad', 'Negative stock', 1, 10, -1, 'now', 'now')`).run(), /CHECK/);
	assert.throws(() => db.prepare("INSERT INTO categories (name) VALUES ('  ')").run(), /CHECK/);
});

test('a failed migration rolls back schema changes and its ledger entry', () => {
	const migrationDb = openDatabase(':memory:');
	try {
		migrationDb.exec(`CREATE TABLE schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`);
		assert.throws(() => applyMigration(migrationDb, {
			version: 99,
			up(database) {
				database.exec('CREATE TABLE temporary_migration_table (id INTEGER PRIMARY KEY)');
				throw new Error('Simulated migration failure');
			},
		}), /Simulated migration failure/);
		assert.equal(migrationDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'temporary_migration_table'").get(), undefined);
		assert.equal(migrationDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 99').get(), undefined);
	} finally {
		migrationDb.close();
	}
});

test('fictional seed data is repeatable and includes stock states', () => {
	const originalCategories = db.prepare('SELECT id, name FROM categories ORDER BY id').all();
	const originalProducts = db.prepare('SELECT id, name, inventory_quantity FROM products ORDER BY id').all();
	seed(db);
	assert.deepEqual(db.prepare('SELECT id, name FROM categories ORDER BY id').all(), originalCategories);
	assert.deepEqual(db.prepare('SELECT id, name, inventory_quantity FROM products ORDER BY id').all(), originalProducts);
	assert.ok(originalCategories.length >= 5);
	assert.ok(originalProducts.some((product) => product.inventory_quantity === 0));
	assert.ok(originalProducts.some((product) => product.inventory_quantity > 0));
});

test('parameterized catalog queries support name search, category filtering, and details', () => {
	const searched = getProducts(db, { search: "%' OR 1=1 --" });
	assert.deepEqual(searched, []);
	const moonlit = getProducts(db, { search: 'moonlit' });
	assert.equal(moonlit.length, 1);
	assert.equal(moonlit[0].name, 'Moonlit Grove Booster Pack');
	const accessoriesId = db.prepare("SELECT id FROM categories WHERE name = 'Accessories'").get().id;
	const accessories = getProducts(db, { categoryId: accessoriesId });
	assert.equal(accessories.length, 1);
	assert.equal(accessories[0].category, 'Accessories');
	assert.equal(getProduct(db, 99999), null);
	assert.equal(getProduct(db, 3).available, false);
});

test('public HTTP API supports catalog search, category filtering, details, and safe projections', async () => {
	const categoriesResponse = await fetch(`${baseUrl}/api/categories`);
	assert.equal(categoriesResponse.status, 200);
	const { categories } = await categoriesResponse.json();
	assert.ok(categories.some(({ name }) => name === 'Accessories'));

	const catalogResponse = await fetch(`${baseUrl}/api/products?search=moonlit`);
	assert.equal(catalogResponse.status, 200);
	const catalog = await catalogResponse.json();
	assert.equal(catalog.products.length, 1);
	assert.equal(catalog.products[0].name, 'Moonlit Grove Booster Pack');

	const combined = await fetch(`${baseUrl}/api/products?search=starlight&categoryId=${categories.find(({ name }) => name === 'Accessories').id}`);
	assert.equal(combined.status, 200);
	const combinedResults = await combined.json();
	assert.equal(combinedResults.products.length, 1);
	assert.equal(combinedResults.products[0].name, 'Starlight Deck Sleeves');
	assert.equal(combinedResults.products[0].category, 'Accessories');

	const empty = await fetch(`${baseUrl}/api/products?search=no-such-product`);
	assert.deepEqual((await empty.json()).products, []);

	const accessoriesId = categories.find(({ name }) => name === 'Accessories').id;
	const filtered = await fetch(`${baseUrl}/api/products?categoryId=${accessoriesId}`);
	assert.equal((await filtered.json()).products[0].category, 'Accessories');

	const detailResponse = await fetch(`${baseUrl}/api/products/3`);
	assert.equal(detailResponse.status, 200);
	const { product } = await detailResponse.json();
	assert.equal(product.available, false);
	const publicProductsResponse = await fetch(`${baseUrl}/api/products`);
	assert.equal(publicProductsResponse.status, 200);
	const publicProducts = await publicProductsResponse.json();
	const privateKeys = ['inventory_quantity', 'inventoryQuantity', 'password_hash', 'passwordHash', 'session', 'sessionId', 'session_id', 'cookie'];
	for (const publicProduct of [...publicProducts.products, product]) {
		for (const key of privateKeys) {
			assert.equal(Object.hasOwn(publicProduct, key), false, `public response exposed ${key}`);
		}
	}

	const missing = await fetch(`${baseUrl}/api/products/99999`);
	assert.equal(missing.status, 404);
	const invalidId = await fetch(`${baseUrl}/api/products/0`);
	assert.equal(invalidId.status, 422);
	const invalidCategory = await fetch(`${baseUrl}/api/products?categoryId=not-a-number`);
	assert.equal(invalidCategory.status, 422);
	const unknownCategory = await fetch(`${baseUrl}/api/products?categoryId=99999`);
	assert.equal(unknownCategory.status, 422);
	const tooLongSearch = await fetch(`${baseUrl}/api/products?search=${'x'.repeat(101)}`);
	assert.equal(tooLongSearch.status, 422);

	const writeAttempt = await fetch(`${baseUrl}/api/products`, { method: 'POST' });
	assert.equal(writeAttempt.status, 404);
	assert.deepEqual(await writeAttempt.json(), { errors: ['API route not found.'] });
	const originProbe = await fetch(`${baseUrl}/api/products`, { headers: { Origin: 'https://unexpected.example' } });
	assert.equal(originProbe.headers.get('access-control-allow-origin'), null);
});

test('migration 004 preserves legacy rows and rolls back transactionally in an isolated database', async () => {
	const migrationDb = openDatabase(':memory:');
	try {
		migrationDb.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`);
		applyMigration(migrationDb, initialMigration);
		migrationDb.prepare("INSERT INTO users (id, username, password_hash, admin) VALUES (1, 'LegacyAdmin', 'retained-hash', 1)").run();
		applyMigration(migrationDb, accountMigration);
		applyMigration(migrationDb, managementMigration);
		migrationDb.prepare("INSERT INTO categories (id, name) VALUES (8, 'Legacy Category')").run();
		migrationDb.prepare("INSERT INTO products (id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at) VALUES (27, 'Legacy Product', 'Preserved', 8, 456, 6, 'http://unsafe.example/image', 'created', 'updated')").run();
		migrationDb.prepare("INSERT INTO sessions (sid, sess, expires) VALUES ('session-key', '{}', 12345)").run();
		migrationDb.prepare("INSERT INTO audit_logs (actor_type, actor_user_id, actor_label, action, before_json, after_json, request_id, created_at) VALUES ('user', 1, 'LegacyAdmin', 'legacy.event', '{}', '{}', 'request', 'audit-time')").run();
		const productBefore = migrationDb.prepare('SELECT id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at FROM products WHERE id = 27').get();
		const userBefore = migrationDb.prepare('SELECT id, username, password_hash, role FROM users ORDER BY id').all();
		const sessionBefore = migrationDb.prepare('SELECT * FROM sessions').all();
		const auditBefore = migrationDb.prepare('SELECT id, actor_type, actor_user_id, actor_label, target_user_id, action, before_json, after_json, request_id, created_at FROM audit_logs ORDER BY id').all();
		const migration = await import('../migrations/004-inventory-player-pricing.js');
		applyMigration(migrationDb, migration);
		assert.deepEqual(migrationDb.prepare('SELECT id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at FROM products WHERE id = 27').get(), productBefore);
		const legacyProduct = migrationDb.prepare('SELECT id, sku, status, player_price_cents, low_stock_threshold FROM products WHERE id = 27').get();
		assert.equal(legacyProduct.sku, 'LEGACY-27');
		assert.equal(legacyProduct.status, 'active');
		assert.equal(legacyProduct.player_price_cents, null);
		assert.equal(legacyProduct.low_stock_threshold, 5);
		assert.equal(migrationDb.pragma('foreign_key_check').length, 0);
		assert.equal(migrationDb.prepare('SELECT count(*) AS count FROM inventory_adjustments').get().count, 0);
		assert.deepEqual(migrationDb.prepare('SELECT id, username, password_hash, role FROM users ORDER BY id').all(), userBefore);
		assert.deepEqual(migrationDb.prepare('SELECT * FROM sessions').all(), sessionBefore);
		assert.deepEqual(migrationDb.prepare('SELECT id, actor_type, actor_user_id, actor_label, target_user_id, action, before_json, after_json, request_id, created_at FROM audit_logs ORDER BY id').all(), auditBefore);
		assert.throws(() => migrationDb.prepare("INSERT INTO products (sku, name, description, category_id, price_cents, status, created_at, updated_at) VALUES ('legacy-27', 'Duplicate', 'x', 8, 10, 'draft', 'x', 'x')").run(), /UNIQUE/);
		const productBeforePurchaseMigration = migrationDb.prepare('SELECT id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at FROM products WHERE id = 27').get();
		applyMigration(migrationDb, purchaseMigration);
		assert.deepEqual(migrationDb.prepare('SELECT id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at FROM products WHERE id = 27').get(), productBeforePurchaseMigration);
		const purchaseDefaults = migrationDb.prepare('SELECT regular_limit_enabled, player_limit_enabled, preorders_enabled, planned_allocation FROM products WHERE id = 27').get();
		assert.deepEqual(purchaseDefaults, { regular_limit_enabled: 0, player_limit_enabled: 0, preorders_enabled: 0, planned_allocation: null });
		const legacyLedger = migrationDb.prepare(`INSERT INTO committed_purchases
			(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('legacy-fictional-purchase', 1, 27, 'preorder', 2, '2026-01-01T12:00:00.000Z')`).run();
		const ledgerBefore = migrationDb.prepare('SELECT * FROM committed_purchases WHERE id = ?').get(legacyLedger.lastInsertRowid);
		applyMigration(migrationDb, releaseDateMigration);
		assert.deepEqual(migrationDb.prepare('SELECT id, name, description, category_id, price_cents, inventory_quantity, image_url, created_at, updated_at FROM products WHERE id = 27').get(), productBeforePurchaseMigration);
		assert.throws(() => migrationDb.prepare('UPDATE committed_purchases SET quantity = 9 WHERE id = ?').run(legacyLedger.lastInsertRowid), /immutable|committed/i);
		assert.throws(() => migrationDb.prepare('DELETE FROM committed_purchases WHERE id = ?').run(legacyLedger.lastInsertRowid), /immutable|committed/i);
		assert.deepEqual(migrationDb.prepare('SELECT * FROM committed_purchases WHERE id = ?').get(legacyLedger.lastInsertRowid), ledgerBefore);
		migrationDb.prepare("UPDATE products SET release_date = '2024-02-29' WHERE id = 27").run();
		for (const date of ['2023-02-29', '2024-02-30', '2024-13-01', '2024-2-01', 'not-a-date']) {
			assert.throws(() => migrationDb.prepare('UPDATE products SET release_date = ? WHERE id = 27').run(date), /real YYYY-MM-DD/);
		}
		assert.throws(() => migrationDb.prepare(`INSERT INTO products
			(id, sku, name, description, category_id, price_cents, status, release_date, created_at, updated_at)
			VALUES (28, 'DATE-28', 'Invalid Insert Date', 'Trigger test', 8, 456, 'draft', '2023-02-29', 'created', 'updated')`).run(), /real YYYY-MM-DD/);
		assert.equal(migrationDb.pragma('foreign_key_check').length, 0);
		assert.deepEqual(migrationDb.prepare('SELECT id, username, password_hash, role FROM users ORDER BY id').all(), userBefore);
		assert.deepEqual(migrationDb.prepare('SELECT * FROM sessions').all(), sessionBefore);
		assert.deepEqual(migrationDb.prepare('SELECT id, actor_type, actor_user_id, actor_label, target_user_id, action, before_json, after_json, request_id, created_at FROM audit_logs ORDER BY id').all(), auditBefore);

		const rollbackDb = openDatabase(':memory:');
		try {
			rollbackDb.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`);
			applyMigration(rollbackDb, initialMigration);
			applyMigration(rollbackDb, accountMigration);
			applyMigration(rollbackDb, managementMigration);
			const productColumns = rollbackDb.pragma('table_info(products)').map(({ name }) => name);
			assert.throws(() => applyMigration(rollbackDb, { version: 44, up(database) { migration.up(database); throw new Error('Forced rollback'); } }), /Forced rollback/);
			assert.deepEqual(rollbackDb.pragma('table_info(products)').map(({ name }) => name), productColumns);
			assert.equal(rollbackDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 44').get(), undefined);
		} finally { rollbackDb.close(); }

		const invalidDateDb = openDatabase(':memory:');
		try {
			invalidDateDb.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));`);
			applyMigration(invalidDateDb, initialMigration);
			applyMigration(invalidDateDb, accountMigration);
			applyMigration(invalidDateDb, managementMigration);
			applyMigration(invalidDateDb, inventoryMigration);
			applyMigration(invalidDateDb, purchaseMigration);
			invalidDateDb.prepare("INSERT INTO categories (id, name) VALUES (8, 'Date Category')").run();
			assert.doesNotThrow(() => invalidDateDb.prepare(`INSERT INTO products
				(id, sku, name, description, category_id, price_cents, status, release_date, created_at, updated_at)
				VALUES (27, 'DATE-27', 'Date Product', 'Preflight', 8, 456, 'draft', '2024-99-99', 'created', 'updated')`).run());
			assert.throws(() => applyMigration(invalidDateDb, releaseDateMigration), /invalid release date/);
			assert.equal(invalidDateDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 6').get(), undefined);
			assert.equal(invalidDateDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'products_release_date_%_guard'").get(), undefined);
			assert.deepEqual(invalidDateDb.pragma('foreign_key_check'), []);
		} finally { invalidDateDb.close(); }

		const migrationRollbackDb = openDatabase(':memory:');
		try {
			migrationRollbackDb.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));`);
			applyMigration(migrationRollbackDb, initialMigration);
			applyMigration(migrationRollbackDb, accountMigration);
			applyMigration(migrationRollbackDb, managementMigration);
			applyMigration(migrationRollbackDb, inventoryMigration);
			applyMigration(migrationRollbackDb, purchaseMigration);
			assert.throws(() => applyMigration(migrationRollbackDb, {
				version: 66,
				up(database) {
					releaseDateMigration.up(database);
					throw new Error('Forced corrective migration rollback');
				},
			}), /Forced corrective migration rollback/);
			assert.equal(migrationRollbackDb.prepare('SELECT 1 FROM schema_migrations WHERE version = 66').get(), undefined);
			assert.equal(migrationRollbackDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'products_release_date_insert_guard'").get(), undefined);
			assert.equal(migrationRollbackDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'products_release_date_update_guard'").get(), undefined);
			assert.deepEqual(migrationRollbackDb.pragma('foreign_key_check'), []);
		} finally { migrationRollbackDb.close(); }
	} finally { migrationDb.close(); }
});

test('inventory, lifecycle, categories, pricing privacy, permissions, and audit writes are enforced', () => {
	const owner = db.prepare("INSERT INTO users (username, username_key, password_hash, role, session_version, created_at, updated_at) VALUES ('inventory-owner', 'inventory-owner', 'hash', 'owner', 0, 'now', 'now')").run();
	const account = db.prepare("INSERT INTO users (username, username_key, password_hash, role, session_version, created_at, updated_at) VALUES ('inventory-admin', 'inventory-admin', 'hash', 'administrator', 0, 'now', 'now')").run();
	const actorId = account.lastInsertRowid;
	const categoryId = db.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').get().id;
	const grant = (permissions) => updateEmployeePermissions(db, actorId, permissions.map((key) => ({ key, allowed: true })), owner.lastInsertRowid);
	grant(['inventory.products.add']);
	assert.equal(createProduct(db, { sku: 'new-product', name: 'New Product', description: 'Description', categoryId, priceCents: 200 }, actorId).status, 403);
	grant(['inventory.products.add', 'pricing.regular.change']);
	const created = createProduct(db, { sku: 'new-product', name: 'New Product', description: 'Description', categoryId, priceCents: 200 }, actorId);
	assert.equal(created.status, 201);
	assert.equal(created.product.status, 'draft');
	assert.equal(created.product.quantity, 0);
	assert.equal(createProduct(db, { sku: 'NEW-PRODUCT', name: 'Duplicate SKU', description: 'Description', categoryId }, actorId).status, 409);
	const id = created.product.id;
	grant(['inventory.products.add', 'inventory.products.edit', 'pricing.regular.change']);
	assert.equal(changeProductStatus(db, id, 'publish', actorId).status, 200);
	assert.equal(getProduct(db, id).priceCents, 200);
	assert.equal(getProduct(db, id, 'player').priceCents, 200);
	assert.equal(Object.hasOwn(getProduct(db, id, 'player'), 'playerPriceCents'), false);
	grant(['inventory.products.add', 'inventory.products.edit']);
	assert.equal(updateProduct(db, id, { priceCents: 250 }, actorId).status, 403);
	assert.equal(updateProduct(db, id, { name: 'Unauthorized metadata' }, actorId).status, 200);
	assert.equal(updateProduct(db, id, { priceCents: 250 }, actorId).status, 403);
	grant(['inventory.products.add', 'inventory.products.edit', 'pricing.regular.change']);
	assert.equal(updateProduct(db, id, { priceCents: 250 }, actorId).product.priceCents, 250);
	grant(['inventory.products.add', 'inventory.products.edit', 'pricing.regular.change', 'pricing.player.change']);
	assert.equal(updateProduct(db, id, { playerPriceCents: 175 }, actorId).status, 200);
	assert.equal(getProduct(db, id, 'player').priceCents, 175);
	grant(['inventory.view', 'inventory.quantities.adjust']);
	assert.equal(adjustInventory(db, id, -1, 'invalid decrease', actorId).status, 422);
	assert.equal(adjustInventory(db, id, 4, 'stock received', actorId).quantity, 4);
	assert.equal(adjustInventory(db, id, -1, 'damaged unit', actorId).quantity, 3);
	assert.equal(getInventoryHistory(db, id).length, 2);
	db.exec("CREATE TRIGGER fail_inventory_history BEFORE INSERT ON inventory_adjustments BEGIN SELECT RAISE(ABORT, 'forced history failure'); END");
	assert.throws(() => adjustInventory(db, id, 2, 'rollback check', actorId), /forced history failure/);
	assert.equal(db.prepare('SELECT inventory_quantity FROM products WHERE id = ?').get(id).inventory_quantity, 3);
	db.exec('DROP TRIGGER fail_inventory_history');
	db.exec("CREATE TRIGGER fail_inventory_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'inventory.adjusted' BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END");
	assert.throws(() => adjustInventory(db, id, 2, 'audit rollback check', actorId), /forced audit failure/);
	assert.equal(db.prepare('SELECT inventory_quantity FROM products WHERE id = ?').get(id).inventory_quantity, 3);
	assert.equal(getInventoryHistory(db, id).length, 2);
	db.exec('DROP TRIGGER fail_inventory_audit');
	assert.equal(getInventoryDashboard(db, { status: 'active', lowStock: true }).products.some((product) => product.id === id), true);
	grant(['inventory.categories.manage']);
	const category = createCategory(db, 'Seasonal', actorId);
	assert.equal(category.status, 201);
	assert.equal(updateCategory(db, category.category.id, 'Seasonal Goods', actorId).status, 200);
	assert.equal(updateCategory(db, categoryId, 'Accessories Updated', actorId).status, 200);
	assert.equal(changeProductStatus(db, id, 'archive', actorId).status, 403);
	grant(['inventory.products.delete', 'inventory.products.edit']);
	assert.equal(changeProductStatus(db, id, 'archive', actorId).product.status, 'archived');
	assert.equal(changeProductStatus(db, id, 'restore', actorId).product.status, 'draft');
	assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE target_product_id = ? AND action = 'inventory.adjusted'").get(id));
	assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE target_category_id = ? AND action = 'category.updated'").get(category.category.id));
	assert.equal(db.pragma('foreign_key_check').length, 0);
});

test('purchase settings are authorized, persisted, and audited during both creation and editing', () => {
	const owner = db.prepare("INSERT INTO users (username, username_key, password_hash, role, session_version, created_at, updated_at) VALUES ('settings-owner', 'settings-owner', 'hash', 'owner', 0, 'now', 'now')").run();
	const account = db.prepare("INSERT INTO users (username, username_key, password_hash, role, session_version, created_at, updated_at) VALUES ('settings-admin', 'settings-admin', 'hash', 'administrator', 0, 'now', 'now')").run();
	const actorId = account.lastInsertRowid;
	const categoryId = db.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').get().id;
	const grant = (permissions) => updateEmployeePermissions(db, actorId, permissions.map((key) => ({ key, allowed: true })), owner.lastInsertRowid);
	const fields = {
		sku: 'SETTINGS-CREATE', name: 'Restricted Product', description: 'Purchase settings test',
		categoryId, regularLimitEnabled: true, regularLimitUnits: 4, playerLimitEnabled: true,
		playerLimitUnits: 2, purchaseLimitPeriod: 'monthly', preordersEnabled: true,
		preordersPlayersOnly: true, releaseDate: '2028-02-29', plannedAllocation: 10, preorderAllocation: 4,
	};

	grant(['inventory.products.add']);
	assert.equal(createProduct(db, { ...fields, sku: 'SETTINGS-DENIED' }, actorId).status, 403);
	assert.equal(createProduct(db, { ...fields, unsupportedSetting: true }, actorId).status, 422);

	grant(['inventory.products.add', 'preorders.limits.set', 'preorders.allocations.manage']);
	const created = createProduct(db, fields, actorId);
	assert.equal(created.status, 201);
	assert.equal(created.product.status, 'draft');
	assert.equal(created.product.quantity, 0);
	assert.equal(created.product.regularLimitUnits, 4);
	assert.equal(created.product.playerLimitUnits, 2);
	assert.equal(created.product.purchaseLimitPeriod, 'monthly');
	assert.equal(created.product.preordersPlayersOnly, true);
	assert.equal(created.product.releaseDate, '2028-02-29');
	assert.equal(created.product.plannedAllocation, 10);
	assert.equal(created.product.preorderAllocation, 4);
	const id = created.product.id;
	assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE target_product_id = ? AND action = 'product.purchase_limits.changed'").get(id));
	assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE target_product_id = ? AND action = 'product.preorder_settings.changed'").get(id));

	grant(['inventory.products.add', 'preorders.limits.set']);
	assert.equal(updateProduct(db, id, { releaseDate: '2028-03-01' }, actorId).status, 403);
	grant(['inventory.products.add', 'preorders.allocations.manage']);
	assert.equal(updateProduct(db, id, { regularLimitUnits: 5 }, actorId).status, 403);
	assert.equal(updateProduct(db, id, { unsupportedSetting: true }, actorId).status, 422);

	grant(['inventory.products.add', 'preorders.limits.set', 'preorders.allocations.manage']);
	const updated = updateProduct(db, id, {
		regularLimitUnits: 5, purchaseLimitPeriod: 'weekly', releaseDate: '2028-03-01',
		plannedAllocation: 8, preorderAllocation: 2,
	}, actorId);
	assert.equal(updated.status, 200);
	assert.equal(updated.product.regularLimitUnits, 5);
	assert.equal(updated.product.purchaseLimitPeriod, 'weekly');
	assert.equal(updated.product.releaseDate, '2028-03-01');
	assert.equal(updated.product.plannedAllocation, 8);
	assert.equal(updated.product.preorderAllocation, 2);
	const limitAudit = db.prepare("SELECT before_json, after_json FROM audit_logs WHERE target_product_id = ? AND action = 'product.purchase_limits.changed' ORDER BY id DESC LIMIT 1").get(id);
	const preorderAudit = db.prepare("SELECT before_json, after_json FROM audit_logs WHERE target_product_id = ? AND action = 'product.preorder_settings.changed' ORDER BY id DESC LIMIT 1").get(id);
	assert.equal(JSON.parse(limitAudit.before_json).regularLimitUnits, 4);
	assert.equal(JSON.parse(limitAudit.after_json).regularLimitUnits, 5);
	assert.equal(JSON.parse(preorderAudit.before_json).releaseDate, '2028-02-29');
	assert.equal(JSON.parse(preorderAudit.after_json).releaseDate, '2028-03-01');
	assert.equal(db.pragma('foreign_key_check').length, 0);
});

test('product image writes require an explicitly allowed HTTPS host', () => {
	const owner = db.prepare("INSERT INTO users (username, username_key, password_hash, role, session_version, created_at, updated_at) VALUES ('image-owner', 'image-owner', 'hash', 'owner', 0, 'now', 'now')").run();
	const categoryId = db.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').get().id;
	const priorAllowlist = process.env.PRODUCT_IMAGE_ALLOWED_HOSTS;
	delete process.env.PRODUCT_IMAGE_ALLOWED_HOSTS;
	try {
		assert.equal(createProduct(db, { sku: 'IMAGE-BLOCKED', name: 'Blocked Image', description: 'Image validation', categoryId, imageUrl: 'https://images.example/item.png' }, owner.lastInsertRowid).status, 422);
		process.env.PRODUCT_IMAGE_ALLOWED_HOSTS = 'images.example';
		const safe = createProduct(db, { sku: 'IMAGE-ALLOWED', name: 'Allowed Image', description: 'Image validation', categoryId, imageUrl: 'https://images.example/item.png' }, owner.lastInsertRowid);
		assert.equal(safe.status, 201);
		assert.equal(safe.product.imageUrl, 'https://images.example/item.png');
		assert.equal(createProduct(db, { sku: 'IMAGE-HTTP', name: 'HTTP Image', description: 'Image validation', categoryId, imageUrl: 'http://images.example/item.png' }, owner.lastInsertRowid).status, 422);
	} finally {
		if (priorAllowlist === undefined) delete process.env.PRODUCT_IMAGE_ALLOWED_HOSTS;
		else process.env.PRODUCT_IMAGE_ALLOWED_HOSTS = priorAllowlist;
	}
});
