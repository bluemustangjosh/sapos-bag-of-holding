import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from '../index.js';
import { migrate, openDatabase } from '../migrate.js';
import { seed } from '../seed.js';

const clientOrigin = 'http://localhost:8080';
const sessionSecret = randomBytes(32).toString('base64url');
let directory;
let db;
let server;
let baseUrl;

function createClient() {
	let cookie = '';
	let csrfToken = '';
	return {
		async request(requestPath, { method = 'GET', body, contentType, csrf = true } = {}) {
			const headers = { Origin: clientOrigin };
			if (cookie) headers.Cookie = cookie;
			if (body !== undefined) headers['Content-Type'] = contentType || 'application/json';
			if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['X-CSRF-Token'] = csrfToken;
			const response = await fetch(`${baseUrl}${requestPath}`, {
				method,
				headers,
				body: body === undefined ? undefined : contentType ? body : JSON.stringify(body),
			});
			const setCookie = response.headers.get('set-cookie');
			if (setCookie) cookie = setCookie.split(';', 1)[0];
			const data = await response.json();
			if (data.csrfToken) csrfToken = data.csrfToken;
			return { response, data, cookie };
		},
	};
}

after(async () => {
	if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	if (db?.open) db.close();
	if (directory) await rm(directory, { recursive: true, force: true });
});

test('authenticated image uploads replace safely, reject invalid content, and remove on request', async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'sapos-product-images-'));
	db = openDatabase(path.join(directory, 'catalog.sqlite'));
	await migrate(db);
	seed(db);
	const imageDirectory = path.join(directory, 'product_images');
	server = createApp(db, { sessionSecret, clientOrigin, productImageDir: imageDirectory }).listen(0, '127.0.0.1');
	await new Promise((resolve, reject) => {
		server.once('listening', resolve);
		server.once('error', reject);
	});
	baseUrl = `http://127.0.0.1:${server.address().port}`;

	const client = createClient();
	await client.request('/api/auth/csrf');
	const credentials = {
		username: 'image.owner',
		firstName: 'Image',
		lastName: 'Owner',
		email: 'image.owner@example.test',
		password: 'isolated image test account password!',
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
		body: { sku: 'IMAGE-UPLOAD-TEST', name: 'Image Upload Test', description: 'Isolated image upload test', categoryId },
	});
	assert.equal(created.response.status, 201);
	const productId = created.data.product.id;

	const firstImage = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 30, g: 80, b: 120 } } }).png().toBuffer();
	const guest = createClient();
	await guest.request('/api/auth/csrf');
	const deniedUpload = await guest.request(`/api/admin/products/${productId}/image`, {
		method: 'POST',
		body: firstImage,
		contentType: 'image/png',
	});
	assert.equal(deniedUpload.response.status, 401);

	const firstUpload = await client.request(`/api/admin/products/${productId}/image`, {
		method: 'POST',
		body: firstImage,
		contentType: 'image/png',
	});
	assert.equal(firstUpload.response.status, 200);
	const firstKey = firstUpload.data.product.imageUrl.split('/').pop();
	assert.match(firstKey, /^[a-f0-9]{64}$/);
	assert.ok((await readFile(path.join(imageDirectory, firstKey))).length > 0);

	const imageResponse = await fetch(`${baseUrl}${firstUpload.data.product.imageUrl}`, {
		headers: { Cookie: login.cookie },
	});
	assert.equal(imageResponse.status, 200);
	assert.equal(imageResponse.headers.get('content-type'), 'image/png');
	assert.equal(imageResponse.headers.get('x-content-type-options'), 'nosniff');

	const metadataUpdate = await client.request(`/api/admin/products/${productId}`, {
		method: 'PATCH',
		body: { description: 'Updated without changing the existing image' },
	});
	assert.equal(metadataUpdate.response.status, 200);
	assert.equal(metadataUpdate.data.product.imageUrl, firstUpload.data.product.imageUrl);
	assert.ok((await readFile(path.join(imageDirectory, firstKey))).length > 0);

	const invalidUpload = await client.request(`/api/admin/products/${productId}/image`, {
		method: 'POST',
		body: Buffer.from('not a PNG'),
		contentType: 'image/png',
	});
	assert.equal(invalidUpload.response.status, 422);
	assert.equal(invalidUpload.data.product, undefined);
	assert.equal((await readdir(imageDirectory)).filter((name) => !name.startsWith('.')).join(), firstKey);
	assert.ok((await readFile(path.join(imageDirectory, firstKey))).length > 0);

	const secondImage = await sharp({ create: { width: 3, height: 2, channels: 3, background: { r: 180, g: 40, b: 70 } } }).png().toBuffer();
	const replacement = await client.request(`/api/admin/products/${productId}/image`, {
		method: 'POST',
		body: secondImage,
		contentType: 'image/png',
	});
	assert.equal(replacement.response.status, 200);
	const secondKey = replacement.data.product.imageUrl.split('/').pop();
	assert.notEqual(secondKey, firstKey);
	await assert.rejects(readFile(path.join(imageDirectory, firstKey)), { code: 'ENOENT' });
	assert.equal(db.prepare("SELECT count(*) AS count FROM products WHERE sku = 'IMAGE-UPLOAD-TEST'").get().count, 1);

	const removed = await client.request(`/api/admin/products/${productId}/image`, { method: 'DELETE' });
	assert.equal(removed.response.status, 200);
	assert.equal(removed.data.product.imageUrl, null);
	await assert.rejects(readFile(path.join(imageDirectory, secondKey)), { code: 'ENOENT' });
	assert.equal(db.prepare("SELECT count(*) AS count FROM audit_logs WHERE target_product_id = ? AND action IN ('product.image.uploaded', 'product.image.removed')").get(productId).count, 3);
});
