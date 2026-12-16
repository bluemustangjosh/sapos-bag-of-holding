import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { createApp } from '../index.js';
import { quoteCart } from '../db.js';
import { migrate, openDatabase } from '../migrate.js';
import { seed } from '../seed.js';
import { registerAccount, validateRegistration } from '../user.js';

const clientOrigin = 'http://localhost:8080';
const sessionSecret = randomBytes(32).toString('base64url');
const db = openDatabase(':memory:');
await migrate(db);
seed(db);
db.prepare('UPDATE products SET price_cents = 1995, player_price_cents = 1500, inventory_quantity = 4 WHERE id = 1').run();
db.prepare('UPDATE products SET price_cents = 2050, player_price_cents = NULL, inventory_quantity = 1 WHERE id = 2').run();

const server = createApp(db, { sessionSecret, clientOrigin }).listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
	server.once('listening', resolve);
	server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;

function createClient() {
	let cookie = '';
	let csrfToken = '';
	return {
		async request(path, { method = 'GET', body } = {}) {
			const headers = { Origin: clientOrigin };
			if (cookie) headers.Cookie = cookie;
			if (body !== undefined) headers['Content-Type'] = 'application/json';
			if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;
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

const credentials = (username) => ({
	username,
	firstName: 'Cart',
	lastName: 'Customer',
	email: `${username}@example.test`,
	password: 'isolated cart test password!',
});

async function createFictionalAccount(username) {
	const registration = validateRegistration(credentials(username));
	assert.deepEqual(registration.errors, []);
	return registerAccount(db, registration.account, registration.password);
}

async function registerAndLogin(client, username) {
	const registration = validateRegistration(credentials(username));
	assert.deepEqual(registration.errors, []);
	const account = await registerAccount(db, registration.account, registration.password);
	await client.initializeCsrf();
	const login = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username, password: credentials(username).password },
	});
	assert.equal(login.response.status, 200);
	return account;
}

after(async () => {
	await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	if (db.open) db.close();
});

test('cart quotes use current server prices and cents, without disclosing stock or alternate prices', async () => {
	const client = createClient();
	await client.initializeCsrf();
	const result = await client.request('/api/cart/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 2 }] },
	});

	assert.equal(result.response.status, 200);
	assert.deepEqual(result.data.quote.items[0], {
		name: 'Moonlit Grove Booster Pack',
		category: 'Pokémon Sealed',
		priceCents: 1995,
		imageUrl: null,
		productId: 1,
		quantity: 2,
		lineTotalCents: 3990,
		available: true,
		issue: null,
	});
	assert.equal(result.data.quote.subtotalCents, 3990);
	assert.equal(result.data.quote.canCheckout, true);
	assert.equal('inventoryQuantity' in result.data.quote.items[0], false);
	assert.equal('currentQuantity' in result.data.quote.items[0], false);
	assert.equal('playerPriceCents' in result.data.quote.items[0], false);

	const snapshot = db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get();
	await client.request('/api/cart/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 2 }] },
	});
	assert.deepEqual(db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get(), snapshot);
	assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%order%'").all(), []);
});

test('rejects malformed, duplicate, or client-priced cart lines', async () => {
	const client = createClient();
	await client.initializeCsrf();
	for (const body of [
		{ items: [{ productId: 1, quantity: 0 }] },
		{ items: [{ productId: 1, quantity: 1.5 }] },
		{ items: [{ productId: 1, quantity: 1, priceCents: 1 }] },
		{ items: [{ productId: 1, quantity: 1 }, { productId: 1, quantity: 1 }] },
		{ items: [{ productId: 1, quantity: 1 }], totalCents: 1 },
	]) {
		const result = await client.request('/api/cart/quote', { method: 'POST', body });
		assert.equal(result.response.status, 422);
		assert.ok(Array.isArray(result.data.errors));
	}
});

test('marks over-stock, out-of-stock, and non-active products unavailable without exposing quantities', async () => {
	const client = createClient();
	await client.initializeCsrf();
	const result = await client.request('/api/cart/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 5 }, { productId: 3, quantity: 1 }] },
	});

	assert.equal(result.response.status, 200);
	assert.equal(result.data.quote.canCheckout, false);
	assert.match(result.data.quote.items[0].issue, /quantity is no longer available/);
	assert.match(result.data.quote.items[1].issue, /out of stock/);
	assert.equal('currentQuantity' in result.data.quote.items[0], false);

	db.prepare("UPDATE products SET status = 'archived' WHERE id = 2").run();
	const archived = await client.request('/api/cart/quote', {
		method: 'POST',
		body: { items: [{ productId: 2, quantity: 1 }] },
	});
	assert.equal(archived.response.status, 200);
	assert.equal(archived.data.quote.items[0].name, null);
	assert.equal(archived.data.quote.items[0].available, false);
	assert.equal(archived.data.quote.items[0].priceCents, null);
	db.prepare("UPDATE products SET status = 'active' WHERE id = 2").run();
});

test('uses the live Player price and falls back to Regular pricing', async () => {
	const client = createClient();
	const user = await registerAndLogin(client, 'player.cart');
	db.prepare("UPDATE users SET role = 'player' WHERE id = ?").run(user.id);
	const result = await client.request('/api/cart/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 1 }, { productId: 2, quantity: 1 }] },
	});
	assert.equal(result.response.status, 200);
	assert.deepEqual(result.data.quote.items.map(({ priceCents }) => priceCents), [1500, 2050]);
	assert.equal(result.data.quote.subtotalCents, 3550);
	assert.ok(result.data.quote.items.every((item) => !('playerPriceCents' in item)));
});

	test('enforces independent account limits cumulatively and preserves history across role changes', async () => {
		const account = createClient();
		const { id } = await registerAndLogin(account, 'limit.account');
		db.prepare(`UPDATE products SET regular_limit_enabled = 1, regular_limit_units = 3,
			player_limit_enabled = 1, player_limit_units = 1, purchase_limit_period = 'lifetime' WHERE id = 1`).run();
		db.prepare(`INSERT INTO committed_purchases (source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('fictional-order-1', ?, 1, 'release_day', 2, '2026-12-01T12:00:00.000Z')`).run(id);
		let result = await account.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 2 }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.match(result.data.quote.items[0].issue, /purchase limit/);
		result = await account.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1 }] } });
		assert.equal(result.data.quote.items[0].available, true);
		db.prepare("UPDATE users SET role = 'player' WHERE id = ?").run(id);
		result = await account.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1 }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.match(result.data.quote.items[0].issue, /purchase limit/);

		const other = createClient();
		const otherUser = await registerAndLogin(other, 'limit.other');
		result = await other.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1 }] } });
		assert.equal(result.data.quote.items[0].available, true);
		db.prepare('UPDATE products SET regular_limit_enabled = 0, regular_limit_units = NULL, player_limit_enabled = 0, player_limit_units = NULL WHERE id = 1').run();
		result = await account.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 4 }] } });
		assert.equal(result.data.quote.items[0].available, true);
		assert.equal(db.prepare('SELECT COUNT(*) AS count FROM committed_purchases WHERE account_id = ?').get(otherUser.id).count, 0);
	});

	test('per-release limits count preorder and release-day ledger entries across release-date and membership changes', async () => {
		const account = await createFictionalAccount('release.identity');
		db.prepare(`UPDATE products SET regular_limit_enabled = 1, regular_limit_units = 3,
			player_limit_enabled = 1, player_limit_units = 4, purchase_limit_period = 'release',
			release_date = '2030-01-01', preorders_enabled = 0, planned_allocation = NULL,
			preorder_allocation = NULL, inventory_quantity = 4 WHERE id = 1`).run();
		db.prepare(`INSERT INTO committed_purchases
			(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('release-identity-preorder', ?, 1, 'preorder', 2, '2028-12-01T12:00:00.000Z')`).run(account.id);

		db.prepare("UPDATE products SET release_date = '2029-01-01' WHERE id = 1").run();
		db.prepare(`INSERT INTO committed_purchases
			(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('release-identity-release-day', ?, 1, 'release_day', 1, '2029-01-01T12:00:00.000Z')`).run(account.id);

		let result = quoteCart(db, [{ productId: 1, quantity: 1 }], account.id, new Date('2030-01-02T18:00:00.000Z'));
		assert.equal(result.quote.items[0].available, false);
		assert.match(result.quote.items[0].issue, /release purchase limit/);

		db.prepare("UPDATE users SET role = 'player' WHERE id = ?").run(account.id);
		result = quoteCart(db, [{ productId: 1, quantity: 2 }], account.id, new Date('2030-01-02T18:00:00.000Z'));
		assert.equal(result.quote.items[0].available, false);
		assert.match(result.quote.items[0].issue, /release purchase limit/);
		result = quoteCart(db, [{ productId: 1, quantity: 1 }], account.id, new Date('2030-01-02T18:00:00.000Z'));
		assert.equal(result.quote.items[0].available, true);
		db.prepare(`UPDATE products SET regular_limit_enabled = 0, regular_limit_units = NULL,
			player_limit_enabled = 0, player_limit_units = NULL, purchase_limit_period = 'release',
			release_date = NULL, inventory_quantity = 4 WHERE id = 1`).run();
	});

	test('daily, weekly, and monthly limits use Chicago half-open boundaries across DST', async () => {
		const cases = [
			{ period: 'daily', start: '2026-03-08T06:00:00.000Z', end: '2026-03-09T05:00:00.000Z', now: '2026-03-08T18:00:00.000Z', hours: 23 },
			{ period: 'weekly', start: '2026-03-02T06:00:00.000Z', end: '2026-03-09T05:00:00.000Z', now: '2026-03-08T18:00:00.000Z', hours: 167 },
			{ period: 'monthly', start: '2026-04-01T05:00:00.000Z', end: '2026-05-01T05:00:00.000Z', now: '2026-04-15T18:00:00.000Z', hours: 720 },
			{ period: 'daily', start: '2026-11-01T05:00:00.000Z', end: '2026-11-02T06:00:00.000Z', now: '2026-11-01T18:00:00.000Z', hours: 25 },
		];
		for (const [index, boundary] of cases.entries()) {
			assert.equal((Date.parse(boundary.end) - Date.parse(boundary.start)) / 3_600_000, boundary.hours);
			db.prepare(`UPDATE products SET regular_limit_enabled = 1, regular_limit_units = 1,
				player_limit_enabled = 0, player_limit_units = NULL, purchase_limit_period = ?,
				release_date = NULL, preorders_enabled = 0, planned_allocation = NULL,
				preorder_allocation = NULL, inventory_quantity = 4 WHERE id = 1`).run(boundary.period);
			const account = await createFictionalAccount(`period.boundary.${index}`);
			const prior = new Date(Date.parse(boundary.start) - 1).toISOString();
			db.prepare(`INSERT INTO committed_purchases
				(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
				VALUES (?, ?, 1, 'release_day', 1, ?)`).run(`period-prior-${index}`, account.id, prior);
			let result = quoteCart(db, [{ productId: 1, quantity: 1 }], account.id, new Date(boundary.now));
			assert.equal(result.quote.items[0].available, true, `${boundary.period} excludes the instant before its start`);

			db.prepare(`INSERT INTO committed_purchases
				(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
				VALUES (?, ?, 1, 'preorder', 1, ?)`).run(`period-start-${index}`, account.id, boundary.start);
			result = quoteCart(db, [{ productId: 1, quantity: 1 }], account.id, new Date(boundary.now));
			assert.equal(result.quote.items[0].available, false, `${boundary.period} includes its start instant`);

			const nextAccount = await createFictionalAccount(`period.next.${index}`);
			db.prepare(`INSERT INTO committed_purchases
				(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
				VALUES (?, ?, 1, 'preorder', 1, ?)`).run(`period-end-${index}`, nextAccount.id, boundary.end);
			result = quoteCart(db, [{ productId: 1, quantity: 1 }], nextAccount.id, new Date(boundary.end));
			assert.equal(result.quote.items[0].available, false, `${boundary.period} start is inclusive at the next boundary`);
		}
		db.prepare(`UPDATE products SET regular_limit_enabled = 0, regular_limit_units = NULL,
			player_limit_enabled = 0, player_limit_units = NULL, purchase_limit_period = 'release',
			release_date = NULL, inventory_quantity = 4 WHERE id = 1`).run();
	});

	test('validates preorder eligibility and allocations without allowing early release-day purchases', async () => {
		const player = createClient();
		const { id } = await registerAndLogin(player, 'preorder.player');
		db.prepare("UPDATE users SET role = 'player' WHERE id = ?").run(id);
		db.prepare(`UPDATE products SET release_date = '2099-01-01', preorders_enabled = 1,
			preorders_players_only = 1, planned_allocation = 100, preorder_allocation = 100 WHERE id = 1`).run();
		let result = await player.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1 }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.match(result.data.quote.items[0].issue, /before the release date/);
		result = await player.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1, purchaseType: 'preorder' }] } });
		assert.equal(result.data.quote.items[0].available, true);
		assert.equal(result.data.quote.items[0].purchaseType, 'preorder');
		db.prepare("INSERT INTO committed_purchases (source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at) VALUES ('fictional-preorder-1', ?, 1, 'preorder', 2, '2026-12-01T12:00:00.000Z')").run(id);
		db.prepare('UPDATE products SET preorder_allocation = 0 WHERE id = 1').run();
		result = await player.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1, purchaseType: 'preorder' }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.match(result.data.quote.items[0].issue, /preorder allocation/);

		const regular = createClient();
		const regularUser = await registerAndLogin(regular, 'preorder.regular');
		result = await regular.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1, purchaseType: 'preorder' }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.match(result.data.quote.items[0].issue, /limited to Players/);
		assert.throws(() => db.prepare('UPDATE products SET preorder_allocation = 101 WHERE id = 1').run(), /CHECK|Invalid/);
		db.prepare("UPDATE products SET status = 'archived' WHERE id = 1").run();
		result = await player.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1, purchaseType: 'preorder' }] } });
		assert.equal(result.data.quote.items[0].available, false);
		assert.equal(result.data.quote.items[0].name, null);
		assert.equal(db.prepare('SELECT COUNT(*) AS count FROM committed_purchases WHERE account_id = ?').get(regularUser.id).count, 0);
		db.prepare(`UPDATE products SET status = 'active', release_date = '2026-01-01',
			preorders_enabled = 1, preorders_players_only = 1, planned_allocation = 5,
			preorder_allocation = 2, inventory_quantity = 4 WHERE id = 2`).run();
		db.prepare(`INSERT INTO committed_purchases
			(source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('preorder-allocation-release-day-ledger', ?, 2, 'release_day', 3, '2026-01-01T12:00:00.000Z')`).run(id);
		let allocationResult = quoteCart(db, [{ productId: 2, quantity: 1 }], id, new Date('2027-01-01T12:00:00.000Z'));
		assert.equal(allocationResult.quote.items[0].available, false);
		assert.match(allocationResult.quote.items[0].issue, /release-day allocation/);
		db.prepare(`UPDATE products SET planned_allocation = 10, preorder_allocation = 0, inventory_quantity = 0 WHERE id = 2`).run();
		allocationResult = quoteCart(db, [{ productId: 2, quantity: 1 }], id, new Date('2027-01-01T12:00:00.000Z'));
		assert.equal(allocationResult.quote.items[0].available, false);
		assert.match(allocationResult.quote.items[0].issue, /out of stock/);
		db.prepare(`UPDATE products SET preorder_allocation = 10 WHERE id = 2`).run();
		const incomingOnlyPlayer = await createFictionalAccount('preorder.incoming.only');
		db.prepare("UPDATE users SET role = 'player' WHERE id = ?").run(incomingOnlyPlayer.id);
		allocationResult = quoteCart(db, [{ productId: 2, quantity: 1, purchaseType: 'preorder' }], incomingOnlyPlayer.id, new Date('2025-01-01T12:00:00.000Z'));
		assert.equal(allocationResult.quote.items[0].available, true);
		db.prepare(`UPDATE products SET status = 'active', release_date = NULL, preorders_enabled = 0,
			preorders_players_only = 0, planned_allocation = NULL, preorder_allocation = NULL,
			inventory_quantity = 1 WHERE id = 2`).run();
		db.prepare(`UPDATE products SET release_date = NULL, preorders_enabled = 0,
			preorders_players_only = 0, planned_allocation = NULL, preorder_allocation = NULL,
			status = 'active', inventory_quantity = 4 WHERE id = 1`).run();
		assert.equal(db.prepare('SELECT status FROM products WHERE id = 1').get().status, 'active');
	});

	test('rejects duplicate committed transaction identifiers and does not mutate inventory on quotes', async () => {
		const customer = createClient();
		const user = await registerAndLogin(customer, 'duplicate.purchase');
		const before = db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get().inventory_quantity;
		db.prepare(`INSERT INTO committed_purchases (source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('fictional-duplicate-id', ?, 1, 'release_day', 1, '2026-12-01T12:00:00.000Z')`).run(user.id);
		assert.throws(() => db.prepare(`INSERT INTO committed_purchases (source_transaction_id, account_id, product_id, purchase_type, quantity, committed_at)
			VALUES ('fictional-duplicate-id', ?, 1, 'release_day', 1, '2026-12-01T12:00:00.000Z')`).run(user.id), /UNIQUE/);
		await customer.request('/api/cart/quote', { method: 'POST', body: { items: [{ productId: 1, quantity: 1 }] } });
		assert.equal(db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get().inventory_quantity, before);
		assert.equal(db.prepare('SELECT COUNT(*) AS count FROM committed_purchases WHERE account_id = ?').get(user.id).count, 1);
	});

test('checkout quote requires authentication and revalidates without creating orders', async () => {
	const guest = createClient();
	await guest.initializeCsrf();
	const unauthenticated = await guest.request('/api/checkout/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 1 }] },
	});
	assert.equal(unauthenticated.response.status, 401);

	const customer = createClient();
	const user = await registerAndLogin(customer, 'checkout.customer');
	const before = db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get().inventory_quantity;
	const result = await customer.request('/api/checkout/quote', {
		method: 'POST',
		body: { items: [{ productId: 1, quantity: 1 }] },
	});
	assert.equal(result.response.status, 200);
	assert.deepEqual(result.data.contact, { firstName: 'Cart', lastName: 'Customer', email: 'checkout.customer@example.test' });
	assert.equal(result.data.pickupMethod, 'in_store');
	assert.equal(result.data.quote.canCheckout, true);
	assert.equal(db.prepare('SELECT inventory_quantity FROM products WHERE id = 1').get().inventory_quantity, before);
	assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(user.id).role, 'regular');
});
