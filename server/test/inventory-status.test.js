import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import { createApp } from '../index.js';
import { migrate, openDatabase } from '../migrate.js';
import { seed } from '../seed.js';

const clientOrigin = 'http://localhost:8080';
const sessionSecret = randomBytes(32).toString('base64url');
const db = openDatabase(':memory:');
await migrate(db);
seed(db);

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
	};
}

after(async () => {
	await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	if (db.open) db.close();
});

test('adjustments use their own route and priced draft lifecycle actions accept no fields', async () => {
	const client = createClient();
	await client.request('/api/auth/csrf');
	const credentials = {
		username: 'status.owner',
		firstName: 'Status',
		lastName: 'Owner',
		email: 'status.owner@example.test',
		password: 'isolated status test account password!',
	};
	const registration = await client.request('/api/auth/register', { method: 'POST', body: credentials });
	assert.equal(registration.response.status, 201);
	db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(registration.data.user.id);
	const login = await client.request('/api/auth/login', {
		method: 'POST',
		body: { username: credentials.username, password: credentials.password },
	});
	assert.equal(login.response.status, 200);

	const categoryId = db.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').get().id;
	const created = await client.request('/api/admin/products', {
		method: 'POST',
		body: {
			sku: 'STATUS-ROUTE-TEST',
			name: 'Status Route Test',
			description: 'Isolated status route regression test',
			categoryId,
			priceCents: 1995,
		},
	});
	assert.equal(created.response.status, 201);
	assert.equal(created.data.product.status, 'draft');
	const productId = created.data.product.id;

	const adjustment = await client.request(`/api/admin/products/${productId}/adjustments`, {
		method: 'POST',
		body: { delta: 2, reason: 'isolated test stock receipt' },
	});
	assert.equal(adjustment.response.status, 200);
	assert.equal(adjustment.data.quantity, 2);
	assert.equal(db.prepare('SELECT inventory_quantity FROM products WHERE id = ?').get(productId).inventory_quantity, 2);
	assert.equal(db.prepare('SELECT count(*) AS count FROM inventory_adjustments WHERE product_id = ?').get(productId).count, 1);

	const rejectedFields = await client.request(`/api/admin/products/${productId}/publish`, {
		method: 'POST',
		body: { status: 'active' },
	});
	assert.equal(rejectedFields.response.status, 422);
	assert.deepEqual(rejectedFields.data.errors, ['Status actions do not accept fields.']);
	assert.equal(db.prepare('SELECT status FROM products WHERE id = ?').get(productId).status, 'draft');

	const published = await client.request(`/api/admin/products/${productId}/publish`, { method: 'POST' });
	assert.equal(published.response.status, 200);
	assert.equal(published.data.product.status, 'active');
	const archived = await client.request(`/api/admin/products/${productId}/archive`, { method: 'POST' });
	assert.equal(archived.response.status, 200);
	assert.equal(archived.data.product.status, 'archived');
	const restored = await client.request(`/api/admin/products/${productId}/restore`, { method: 'POST' });
	assert.equal(restored.response.status, 200);
	assert.equal(restored.data.product.status, 'draft');

	assert.deepEqual(
		db.prepare('SELECT action FROM audit_logs WHERE target_product_id = ? ORDER BY id').all(productId).map(({ action }) => action),
		['product.created', 'inventory.adjusted', 'product.published', 'product.archived', 'product.restored'],
	);
});
