import express from 'express';
import cors from 'cors';
import session from 'express-session';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
	adjustInventory, changeProductStatus, createCategory, createProduct, getCategories,
	canUploadProductImage, clearProductImage, getEffectiveCustomerRole, getInventoryDashboard, getInventoryHistory, getInventoryProduct,
	getProduct, getProductImageRecord, getProducts, getStoredProductImageKey, quoteCart, saveProductImage, updateCategory, updateProduct,
} from './db.js';
import { ensureProductImageDirectory, removeProductImageFile, stageProductImage } from './product-images.js';
import { migrate, openDatabase } from './migrate.js';
import { seed } from './seed.js';
import {
	authenticateAccount,
	changeAccountPassword,
	changeManagedRole,
	changeOwnerRole,
	getAccountById,
	getEmployeePermissions,
	getEffectivePermissionKeys,
	getPermissionCatalog,
	getSafeAccount,
	hasPermission,
	isUniqueConstraint,
	isOwnerOrSuperAdministrator,
	listAuditLogs,
	listEmployees,
	normalizeUsername,
	searchAccountsForOwnerManagement,
	searchCustomers,
	registerAccount,
	updateEmployeePermissions,
	updateAccountProfile,
	validateRegistration,
} from './user.js';
import { IDLE_TIMEOUT_MS, SQLiteSessionStore } from './session-store.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const MAX_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'sapos.sid';

function invalidQuery(message) {
	return { errors: [message] };
}

function errorsResponse(res, status, errors) {
	return res.status(status).json({ errors });
}

function regenerateSession(req) {
	return new Promise((resolve, reject) => {
		req.session.regenerate((error) => error ? reject(error) : resolve());
	});
}

function saveSession(req) {
	return new Promise((resolve, reject) => {
		req.session.save((error) => error ? reject(error) : resolve());
	});
}

function destroySession(req) {
	return new Promise((resolve, reject) => {
		req.session.destroy((error) => error ? reject(error) : resolve());
	});
}

function safeLoginKey(value) {
	if (typeof value !== 'string') return '';
	return normalizeUsername(value).slice(0, 30);
}

export function createApp(db, options = {}) {
	const app = express();
	const clientOrigin = options.clientOrigin || process.env.CLIENT_ORIGIN || 'http://localhost:8080';
	const sessionSecret = options.sessionSecret ?? process.env.SESSION_SECRET;
	const configuredImageDirectory = options.productImageDir ?? process.env.PRODUCT_IMAGE_DIR;
	if (typeof sessionSecret !== 'string' || !sessionSecret) {
		throw new Error('SESSION_SECRET must be supplied through the environment or explicit test configuration.');
	}
	const sessionStore = options.sessionStore || new SQLiteSessionStore(db);
	app.locals.sessionStore = sessionStore;
	app.locals.productImageDirectory = configuredImageDirectory;

	app.use(cors({
		origin: (origin, callback) => callback(null, !origin || origin === clientOrigin),
		credentials: true,
		allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
	}));
	app.use('/api', (req, res, next) => {
		res.set('Cache-Control', 'no-store');
		next();
	});
	app.use(express.json({ limit: '16kb' }));
	app.use(session({
		name: SESSION_COOKIE,
		secret: sessionSecret,
		store: sessionStore,
		resave: false,
		saveUninitialized: false,
		rolling: true,
		cookie: {
			httpOnly: true,
			sameSite: 'lax',
			secure: process.env.NODE_ENV === 'production',
			maxAge: IDLE_TIMEOUT_MS,
			path: '/',
		},
	}));

	app.use((req, res, next) => {
		req.user = null;
		if (!req.session?.userId) return next();
		const expired = !Number.isSafeInteger(req.session.authenticatedAt)
			|| Date.now() - req.session.authenticatedAt >= MAX_SESSION_LIFETIME_MS;
		const user = expired ? null : getAccountById(db, req.session.userId);
		if (!user || user.session_version !== req.session.sessionVersion) {
			return req.session.regenerate((error) => {
				if (error) return next(error);
				req.session.csrfToken = randomBytes(32).toString('base64url');
				next();
			});
		}
		req.user = user;
		next();
	});

	app.get('/api/auth/csrf', (req, res) => {
		if (!req.session.csrfToken) req.session.csrfToken = randomBytes(32).toString('base64url');
		res.json({ csrfToken: req.session.csrfToken });
	});

	app.get('/api/auth/me', (req, res) => {
		res.json({ user: getSafeAccount(req.user) });
	});

	function requireOrigin(req, res, next) {
		if (req.get('Origin') !== clientOrigin) {
			return errorsResponse(res, 403, ['Request origin is not allowed.']);
		}
		next();
	}

	function requireCsrf(req, res, next) {
		const expected = req.session?.csrfToken;
		const supplied = req.get('X-CSRF-Token');
		if (typeof expected !== 'string' || typeof supplied !== 'string') {
			return errorsResponse(res, 403, ['CSRF validation failed.']);
		}
		const expectedBuffer = Buffer.from(expected);
		const suppliedBuffer = Buffer.from(supplied);
		if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
			return errorsResponse(res, 403, ['CSRF validation failed.']);
		}
		next();
	}

	function requireAuthenticated(req, res, next) {
		if (!req.user) return errorsResponse(res, 401, ['You need to log in.']);
		next();
	}

	function requireOwner(req, res, next) {
		if (!req.user) return errorsResponse(res, 401, ['You need to log in.']);
		if (!isOwnerOrSuperAdministrator(req.user)) return errorsResponse(res, 403, ['Owner or Super Administrator access is required.']);
		next();
	}

	function requirePermission(permissionKey) {
		return (req, res, next) => {
			if (!req.user) return errorsResponse(res, 401, ['You need to log in.']);
			if (!hasPermission(db, req.user, permissionKey)) return errorsResponse(res, 403, ['You do not have permission to perform this action.']);
			next();
		};
	}

	const registrationLimiter = rateLimit({
		windowMs: 60 * 60 * 1000,
		limit: 5,
		standardHeaders: 'draft-8',
		legacyHeaders: false,
		handler: (req, res) => errorsResponse(res, 429, ['Too many registration attempts. Try again later.']),
	});
	const overallLoginLimiter = rateLimit({
		windowMs: 15 * 60 * 1000,
		limit: 50,
		standardHeaders: 'draft-8',
		legacyHeaders: false,
		handler: (req, res) => errorsResponse(res, 429, ['Too many login attempts. Try again later.']),
	});
	const accountLoginLimiter = rateLimit({
		windowMs: 15 * 60 * 1000,
		limit: 5,
		skipSuccessfulRequests: true,
		keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${safeLoginKey(req.body?.username)}`,
		standardHeaders: 'draft-8',
		legacyHeaders: false,
		handler: (req, res) => errorsResponse(res, 429, ['Too many login attempts. Try again later.']),
	});

	app.post('/api/auth/register', requireOrigin, requireCsrf, registrationLimiter, async (req, res) => {
		const validated = validateRegistration(req.body);
		if (validated.errors.length) return errorsResponse(res, 422, validated.errors);
		try {
			const account = await registerAccount(db, validated.account, validated.password);
			res.status(201).json({ user: getSafeAccount(account) });
		} catch (error) {
			if (isUniqueConstraint(error)) return errorsResponse(res, 409, ['Registration details are unavailable.']);
			throw error;
		}
	});

	app.post('/api/auth/login', requireOrigin, requireCsrf, overallLoginLimiter, accountLoginLimiter, async (req, res) => {
		const username = req.body?.username;
		const password = req.body?.password;
		const account = await authenticateAccount(db, username, password);
		if (!account) return errorsResponse(res, 401, ['Username or password is incorrect.']);

		await regenerateSession(req);
		req.session.userId = account.id;
		req.session.sessionVersion = account.session_version;
		req.session.authenticatedAt = Date.now();
		req.session.csrfToken = randomBytes(32).toString('base64url');
		await saveSession(req);
		res.json({ user: getSafeAccount(account), csrfToken: req.session.csrfToken });
	});

	app.post('/api/auth/logout', requireOrigin, requireCsrf, async (req, res) => {
		await destroySession(req);
		const { maxAge, ...cookieOptions } = app.get('sessionCookieOptions');
		res.clearCookie(SESSION_COOKIE, cookieOptions);
		res.json({ user: null });
	});

	app.get('/api/account', requireAuthenticated, (req, res) => {
		res.json({ user: getSafeAccount(req.user) });
	});

	app.patch('/api/account', requireAuthenticated, requireOrigin, requireCsrf, async (req, res) => {
		try {
			const result = await updateAccountProfile(db, req.user, req.body);
			if (result.errors.length) return errorsResponse(res, result.status, result.errors);
			res.json({ user: getSafeAccount(result.account) });
		} catch (error) {
			if (isUniqueConstraint(error)) return errorsResponse(res, 409, ['Profile details are unavailable.']);
			throw error;
		}
	});

	app.patch('/api/account/password', requireAuthenticated, requireOrigin, requireCsrf, async (req, res) => {
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).some((key) => !['currentPassword', 'newPassword'].includes(key))) {
			return errorsResponse(res, 422, ['Provide only the current and new password fields.']);
		}
		const result = await changeAccountPassword(db, req.user, req.body?.currentPassword, req.body?.newPassword);
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		await destroySession(req);
		const { maxAge, ...cookieOptions } = app.get('sessionCookieOptions');
		res.clearCookie(SESSION_COOKIE, cookieOptions);
		res.json({ user: null });
	});

	app.get('/api/admin/accounts', requirePermission('customers.accounts.view'), (req, res) => {
		const search = req.query.search ?? '';
		if (typeof search !== 'string' || search.length > 80) {
			return errorsResponse(res, 422, ['Customer search must be text no longer than 80 characters.']);
		}
		res.json({ accounts: searchCustomers(db, search) });
	});

	app.patch('/api/admin/accounts/:id/role', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) {
			return errorsResponse(res, 422, ['Account ID must be a positive integer.']);
		}
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, 'role')) {
			return errorsResponse(res, 422, ['Provide only a Regular, Player, or Administrator role.']);
		}
		const result = changeManagedRole(db, Number(req.params.id), req.body.role, req.user.id);
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		res.json({ account: result.account });
	});

	app.get('/api/admin/permissions', requireOwner, (req, res) => {
		res.json({ permissions: getPermissionCatalog() });
	});

	app.get('/api/admin/employees', requireOwner, (req, res) => {
		res.json({ employees: listEmployees(db) });
	});

	app.get('/api/admin/employees/:id/permissions', requireOwner, (req, res) => {
		if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) {
			return errorsResponse(res, 422, ['Account ID must be a positive integer.']);
		}
		const result = getEmployeePermissions(db, Number(req.params.id));
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		res.json({ employee: result.employee });
	});

	app.put('/api/admin/employees/:id/permissions', requireOwner, requireOrigin, requireCsrf, (req, res) => {
		if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) {
			return errorsResponse(res, 422, ['Account ID must be a positive integer.']);
		}
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || !Array.isArray(req.body.permissions)) {
			return errorsResponse(res, 422, ['Provide only a permissions array.']);
		}
		const result = updateEmployeePermissions(db, Number(req.params.id), req.body.permissions, req.user.id);
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		res.json({ employee: result.employee });
	});

	app.patch('/api/super-admin/owners/:id/role', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) {
			return errorsResponse(res, 422, ['Account ID must be a positive integer.']);
		}
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, 'role')) {
			return errorsResponse(res, 422, ['Provide only the Owner or Regular role.']);
		}
		const result = changeOwnerRole(db, Number(req.params.id), req.body.role, req.user.id);
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		res.json({ account: result.account });
	});

	app.get('/api/super-admin/accounts', requireAuthenticated, (req, res) => {
		if (req.user.role !== 'super_admin') return errorsResponse(res, 403, ['Super Administrator access is required.']);
		const search = req.query.search ?? '';
		if (typeof search !== 'string' || search.length > 80) {
			return errorsResponse(res, 422, ['Account search must be text no longer than 80 characters.']);
		}
		res.json({ accounts: searchAccountsForOwnerManagement(db, search) });
	});

	app.get('/api/admin/audit-logs', requireOwner, (req, res) => {
		const rawLimit = req.query.limit ?? '50';
		const rawBefore = req.query.before;
		if (typeof rawLimit !== 'string' || !/^\d{1,3}$/.test(rawLimit)
			|| Number(rawLimit) < 1 || Number(rawLimit) > 100) {
			return errorsResponse(res, 422, ['Audit page size must be between 1 and 100.']);
		}
		let beforeId;
		if (rawBefore !== undefined) {
			if (typeof rawBefore !== 'string' || !/^[1-9]\d*$/.test(rawBefore) || !Number.isSafeInteger(Number(rawBefore))) {
				return errorsResponse(res, 422, ['Audit cursor must be a positive integer.']);
			}
			beforeId = Number(rawBefore);
		}
		res.json({ entries: listAuditLogs(db, { limit: Number(rawLimit), beforeId }) });
	});

	app.get('/api/account/permissions', requireAuthenticated, (req, res) => {
		res.json({ permissions: getEffectivePermissionKeys(db, req.user) });
	});

	app.get('/api/categories', (req, res) => {
		res.json({ categories: getCategories(db) });
	});

	function validId(raw) {
		return typeof raw === 'string' && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw));
	}

	function statusResult(res, result, key) {
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		return res.status(result.status).json({ [key]: result[key] });
	}

	function protectedInventory(allowAdjustmentOnly = false) {
		return (req, res, next) => {
			if (!req.user) return errorsResponse(res, 401, ['You need to log in.']);
			const canView = hasPermission(db, req.user, 'inventory.view');
			const canAdjust = hasPermission(db, req.user, 'inventory.quantities.adjust');
			if (canView && (!allowAdjustmentOnly || canAdjust)) return next();
			return errorsResponse(res, 403, [allowAdjustmentOnly
				? 'Inventory view and quantity-adjustment permissions are required.'
				: 'You do not have permission to view inventory.']);
		};
	}

	app.get('/api/admin/inventory', protectedInventory(), (req, res) => {
		const search = req.query.search ?? '';
		if (typeof search !== 'string' || search.length > 100) return errorsResponse(res, 422, ['Search must be text no longer than 100 characters.']);
		const rawCategory = req.query.categoryId;
		let categoryId = null;
		if (rawCategory !== undefined) {
			if (!validId(rawCategory)) return errorsResponse(res, 422, ['Category ID must be a positive integer.']);
			categoryId = Number(rawCategory);
		}
		const availability = req.query.availability ?? '';
		if (!['', 'in_stock', 'out_of_stock'].includes(availability)) return errorsResponse(res, 422, ['Availability filter is invalid.']);
		const rawLowStock = req.query.lowStock ?? 'false';
		if (!['true', 'false'].includes(rawLowStock)) return errorsResponse(res, 422, ['Low-stock filter is invalid.']);
		const productStatus = req.query.status ?? '';
		if (!['', 'draft', 'active', 'archived'].includes(productStatus)) return errorsResponse(res, 422, ['Product status filter is invalid.']);
		const result = getInventoryDashboard(db, { search: search.trim(), categoryId, availability, lowStock: rawLowStock === 'true', status: productStatus }, { playerPrice: hasPermission(db, req.user, 'pricing.player.change') });
		res.json(result);
	});

	app.get('/api/admin/inventory/:id', protectedInventory(), (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		const product = getInventoryProduct(db, Number(req.params.id), { playerPrice: hasPermission(db, req.user, 'pricing.player.change') });
		if (!product) return errorsResponse(res, 404, ['Product not found.']);
		res.json({ product });
	});

	app.post('/api/admin/products/:id/image', requireAuthenticated, requireOrigin, requireCsrf, async (req, res, next) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		const id = Number(req.params.id);
		const authorization = canUploadProductImage(db, id, req.user.id);
		if (authorization.errors.length) return errorsResponse(res, authorization.status, authorization.errors);
		const imageDirectory = await ensureProductImageDirectory(app.locals.productImageDirectory);
		if (!imageDirectory) return errorsResponse(res, 503, ['Image uploads are not configured for this server.']);
		const mimeType = (req.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
		let stagedImage;
		try {
			stagedImage = await stageProductImage(req, imageDirectory, mimeType);
			const result = saveProductImage(db, id, stagedImage, req.user.id);
			if (result.errors.length) {
				await removeProductImageFile(imageDirectory, stagedImage.key);
				return errorsResponse(res, result.status, result.errors);
			}
			if (result.oldImageKey) {
				try { await removeProductImageFile(imageDirectory, result.oldImageKey); }
				catch (error) { console.error('Unable to remove a replaced product image.', error); }
			}
			return statusResult(res, result, 'product');
		} catch (error) {
			if (stagedImage) {
				try { await removeProductImageFile(imageDirectory, stagedImage.key); }
				catch (cleanupError) { console.error('Unable to remove an unreferenced product image.', cleanupError); }
			}
			if (error.status) return errorsResponse(res, error.status, [error.message]);
			return next(error);
		}
	});

	app.delete('/api/admin/products/:id/image', requireAuthenticated, requireOrigin, requireCsrf, async (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		const id = Number(req.params.id);
		const oldImageKey = getStoredProductImageKey(db, id);
		let imageDirectory = null;
		if (oldImageKey) {
			imageDirectory = await ensureProductImageDirectory(app.locals.productImageDirectory);
			if (!imageDirectory) return errorsResponse(res, 503, ['Image storage is not configured for this server.']);
		}
		const result = clearProductImage(db, id, req.user.id);
		if (result.errors.length) return errorsResponse(res, result.status, result.errors);
		if (result.oldImageKey && imageDirectory) {
			try { await removeProductImageFile(imageDirectory, result.oldImageKey); }
			catch (error) { console.error('Unable to remove a deleted product image.', error); }
		} else if (result.oldImageKey) {
			console.error('Unable to remove a deleted product image because storage is not configured.');
		}
		return statusResult(res, result, 'product');
	});

	app.get('/api/product-images/:key', async (req, res, next) => {
		const image = getProductImageRecord(db, req.params.key);
		if (!image) return errorsResponse(res, 404, ['Image not found.']);
		if (image.status !== 'active' && (!req.user || !hasPermission(db, req.user, 'inventory.view'))) {
			return errorsResponse(res, req.user ? 403 : 401, [req.user ? 'You do not have permission to view this image.' : 'You need to log in.']);
		}
		if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType)) return errorsResponse(res, 404, ['Image not found.']);
		const imageDirectory = await ensureProductImageDirectory(app.locals.productImageDirectory);
		if (!imageDirectory) return errorsResponse(res, 503, ['Image storage is not configured for this server.']);
		const imagePath = path.join(imageDirectory, req.params.key);
		try {
			const fileInfo = await stat(imagePath);
			if (!fileInfo.isFile() || fileInfo.size !== image.sizeBytes) return errorsResponse(res, 404, ['Image not found.']);
		} catch (error) {
			if (error.code === 'ENOENT') return errorsResponse(res, 404, ['Image not found.']);
			return next(error);
		}
		res.set('Content-Type', image.mimeType);
		res.set('Content-Length', String(image.sizeBytes));
		res.set('X-Content-Type-Options', 'nosniff');
		res.set('Cache-Control', 'private, no-store');
		const stream = createReadStream(imagePath);
		stream.on('error', (error) => {
			if (error.code === 'ENOENT') return errorsResponse(res, 404, ['Image not found.']);
			return next(error);
		});
		stream.pipe(res);
	});

	app.post('/api/admin/products', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		const result = createProduct(db, req.body, req.user.id);
		return statusResult(res, result, 'product');
	});

	app.patch('/api/admin/products/:id', requireAuthenticated, requireOrigin, requireCsrf, async (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		const result = updateProduct(db, Number(req.params.id), req.body, req.user.id);
		if (!result.errors.length && result.oldImageKey) {
			const imageDirectory = await ensureProductImageDirectory(app.locals.productImageDirectory);
			if (imageDirectory) {
				try { await removeProductImageFile(imageDirectory, result.oldImageKey); }
				catch (error) { console.error('Unable to remove a replaced product image.', error); }
			} else console.error('Unable to remove a replaced product image because storage is not configured.');
		}
		return statusResult(res, result, 'product');
	});

	app.post('/api/admin/products/:id/adjustments', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).some((key) => !['delta', 'reason'].includes(key))) return errorsResponse(res, 422, ['Provide only an adjustment and reason.']);
		const result = adjustInventory(db, Number(req.params.id), req.body.delta, req.body.reason, req.user.id);
		return statusResult(res, result, 'quantity');
	});

	app.post('/api/admin/products/:id/:action', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		if (req.body && (typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) return errorsResponse(res, 422, ['Status actions do not accept fields.']);
		const result = changeProductStatus(db, Number(req.params.id), req.params.action, req.user.id);
		return statusResult(res, result, 'product');
	});

	app.get('/api/admin/products/:id/adjustments', protectedInventory(true), (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Product ID must be a positive integer.']);
		if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(Number(req.params.id))) return errorsResponse(res, 404, ['Product not found.']);
		res.json({ adjustments: getInventoryHistory(db, Number(req.params.id)) });
	});

	app.post('/api/admin/categories', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || typeof req.body.name !== 'string') return errorsResponse(res, 422, ['Provide only a category name.']);
		return statusResult(res, createCategory(db, req.body.name, req.user.id), 'category');
	});

	app.patch('/api/admin/categories/:id', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!validId(req.params.id)) return errorsResponse(res, 422, ['Category ID must be a positive integer.']);
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || typeof req.body.name !== 'string') return errorsResponse(res, 422, ['Provide only a category name.']);
		return statusResult(res, updateCategory(db, Number(req.params.id), req.body.name, req.user.id), 'category');
	});

	app.post('/api/cart/quote', requireOrigin, requireCsrf, (req, res) => {
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || !Array.isArray(req.body.items)) {
			return errorsResponse(res, 422, ['Provide only cart items.']);
		}
		const result = quoteCart(db, req.body.items, req.user?.id);
		if (result.errors.length) return errorsResponse(res, 422, result.errors);
		res.json({ quote: result.quote });
	});

	app.post('/api/checkout/quote', requireAuthenticated, requireOrigin, requireCsrf, (req, res) => {
		if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
			|| Object.keys(req.body).length !== 1 || !Array.isArray(req.body.items)) {
			return errorsResponse(res, 422, ['Provide only cart items.']);
		}
		if (![req.user.first_name, req.user.last_name, req.user.email].every((value) => typeof value === 'string' && value.trim())) {
			return errorsResponse(res, 422, ['Complete your contact information in your account before checkout.']);
		}
		const result = quoteCart(db, req.body.items, req.user.id);
		if (result.errors.length) return errorsResponse(res, 422, result.errors);
		res.json({
			quote: result.quote,
			contact: {
				firstName: req.user.first_name,
				lastName: req.user.last_name,
				email: req.user.email,
			},
			pickupMethod: 'in_store',
		});
	});

	app.get('/api/products', (req, res, next) => {
		const search = req.query.search ?? '';
		const rawCategoryId = req.query.categoryId;
		if (typeof search !== 'string' || search.length > 100) {
			return res.status(422).json(invalidQuery('Search must be text no longer than 100 characters.'));
		}
		let categoryId = null;
		if (rawCategoryId !== undefined) {
			if (typeof rawCategoryId !== 'string' || !/^[1-9]\d*$/.test(rawCategoryId) || !Number.isSafeInteger(Number(rawCategoryId))) {
				return res.status(422).json(invalidQuery('Category ID must be a positive integer.'));
			}
			categoryId = Number(rawCategoryId);
			if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId)) {
				return res.status(422).json(invalidQuery('Category does not exist.'));
			}
		}
		try {
			res.json({ products: getProducts(db, { search: search.trim(), categoryId, role: getEffectiveCustomerRole(db, req.user?.id) }) });
		} catch (error) {
			next(error);
		}
	});

	app.get('/api/products/:id', (req, res) => {
		if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id))) {
			return res.status(422).json(invalidQuery('Product ID must be a positive integer.'));
		}
		const product = getProduct(db, Number(req.params.id), getEffectiveCustomerRole(db, req.user?.id));
		if (!product) return res.status(404).json({ errors: ['Product not found.'] });
		res.json({ product });
	});

	app.use('/api', (req, res) => {
		res.status(404).json({ errors: ['API route not found.'] });
	});

	app.use((error, req, res, next) => {
		if (res.headersSent) return next(error);
		console.error(error);
		res.status(500).json({ errors: ['An unexpected server error occurred.'] });
	});

	app.set('sessionCookieOptions', {
		httpOnly: true,
		sameSite: 'lax',
		secure: process.env.NODE_ENV === 'production',
		path: '/',
	});
	return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const db = openDatabase(process.env.DB_FILE || path.join(serverDir, 'catalog.sqlite'));
	await migrate(db);
	seed(db);
	const app = createApp(db);
	const cleanupTimer = setInterval(() => app.locals.sessionStore.cleanupExpired(), 5 * 60 * 1000);
	cleanupTimer.unref();
	const server = app.listen(port, () => console.log(`API server on http://localhost:${port}`));
	for (const signal of ['SIGINT', 'SIGTERM']) {
		process.on(signal, () => server.close(() => {
			clearInterval(cleanupTimer);
			db.close();
			process.exit(0);
		}));
	}
}
