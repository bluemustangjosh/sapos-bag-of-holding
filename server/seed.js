import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { migrate, openDatabase } from './migrate.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const databaseFile = process.env.DB_FILE || path.join(serverDir, 'catalog.sqlite');

const categories = [
	{ id: 1, name: 'Pokémon Sealed' },
	{ id: 2, name: 'Magic: The Gathering Singles' },
	{ id: 3, name: 'Yu-Gi-Oh! Singles' },
	{ id: 4, name: 'Accessories' },
	{ id: 5, name: 'Tabletop & Other' },
];

const products = [
	{ id: 1, name: 'Moonlit Grove Booster Pack', description: 'A fictional expansion pack full of forest spirits and curious creatures.', category: 'Pokémon Sealed', priceCents: 499, quantity: 18, imageUrl: null },
	{ id: 2, name: 'Chronicle of the Amber Keep', description: 'A one-of-a-kind fantasy trading card from the made-up Realmwalkers game.', category: 'Magic: The Gathering Singles', priceCents: 1250, quantity: 1, imageUrl: null },
	{ id: 3, name: 'Clockwork Comet Tin', description: 'A small collector tin featuring a whimsical clockwork comet.', category: 'Yu-Gi-Oh! Singles', priceCents: 1799, quantity: 0, imageUrl: null },
	{ id: 4, name: 'Starlight Deck Sleeves', description: 'A set of sturdy, fictional sleeves with a shimmering night-sky pattern.', category: 'Accessories', priceCents: 899, quantity: 32, imageUrl: null },
	{ id: 5, name: 'Pocket Dungeon Dice Set', description: 'A colorful set of polyhedral dice for your next tabletop adventure.', category: 'Tabletop & Other', priceCents: 1299, quantity: 9, imageUrl: null },
];

export function seed(db) {
	const insertCategory = db.prepare('INSERT INTO categories (id, name) VALUES (@id, @name) ON CONFLICT(name) DO NOTHING');
	const insertProduct = db.prepare(`
		INSERT INTO products (id, sku, name, description, category_id, price_cents, player_price_cents, inventory_quantity, low_stock_threshold, status, image_url, created_at, updated_at)
		SELECT @id, @sku, @name, @description, categories.id, @priceCents, NULL, @quantity, 5, 'active', @imageUrl,
			strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		FROM categories WHERE categories.name = @category
		ON CONFLICT(id) DO NOTHING
	`);
	const insertSeed = db.transaction(() => {
		for (const category of categories) insertCategory.run(category);
		for (const product of products) insertProduct.run({ ...product, sku: `SEED-${product.id}` });
	});
	insertSeed.immediate();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const db = openDatabase(databaseFile);
	try {
		await migrate(db);
		seed(db);
		console.log('Fictional catalog seed data is present.');
	} finally {
		db.close();
	}
}
