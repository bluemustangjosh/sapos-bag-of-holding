function escapedLike(value) {
	return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

function safeImageUrl(value) {
	if (!value) return null;
	try {
		const url = new URL(value);
		const allowedHosts = (process.env.PRODUCT_IMAGE_ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
		return url.protocol === 'https:' && !url.username && !url.password && allowedHosts.includes(url.hostname.toLowerCase()) ? value : null;
	} catch {
		return null;
	}
}

function productImageUrl(imageUrl, storageKey) {
	if (storageKey) return `/api/product-images/${storageKey}`;
	return safeImageUrl(imageUrl);
}

export function getCategories(db) {
	return db.prepare('SELECT id, name FROM categories ORDER BY name COLLATE NOCASE').all();
}

export function getProducts(db, { search = '', categoryId = null, role = 'regular' } = {}) {
	const filters = ['p.status = \'active\''];
	const params = {};
	if (search) {
		filters.push("(lower(p.name) LIKE lower(@search) ESCAPE '\\' OR lower(p.sku) LIKE lower(@search) ESCAPE '\\')");
		params.search = escapedLike(search);
	}
	if (categoryId !== null) {
		filters.push('p.category_id = @categoryId');
		params.categoryId = categoryId;
	}
	const price = role === 'player' ? 'COALESCE(p.player_price_cents, p.price_cents)' : 'p.price_cents';
	return db.prepare(`
		SELECT p.id, p.name, p.description, c.name AS category,
			${price} AS priceCents, p.image_url AS imageUrl, p.image_storage_key AS imageStorageKey,
			(p.inventory_quantity > 0) AS available, p.release_date AS releaseDate,
			p.preorders_enabled AS preordersEnabled, p.preorders_players_only AS preordersPlayersOnly,
			p.regular_limit_enabled AS regularLimitEnabled, p.regular_limit_units AS regularLimitUnits,
			p.player_limit_enabled AS playerLimitEnabled, p.player_limit_units AS playerLimitUnits,
			p.purchase_limit_period AS purchaseLimitPeriod
		FROM products AS p JOIN categories AS c ON c.id = p.category_id
		WHERE ${filters.join(' AND ')} ORDER BY p.name COLLATE NOCASE
	`).all(params).map(({ imageStorageKey, ...product }) => ({ ...product, imageUrl: productImageUrl(product.imageUrl, imageStorageKey), available: Boolean(product.available), preordersEnabled: Boolean(product.preordersEnabled), preordersPlayersOnly: Boolean(product.preordersPlayersOnly), regularLimitEnabled: Boolean(product.regularLimitEnabled), playerLimitEnabled: Boolean(product.playerLimitEnabled) }));
}

export function getProduct(db, id, role = 'regular') {
	const price = role === 'player' ? 'COALESCE(p.player_price_cents, p.price_cents)' : 'p.price_cents';
	const product = db.prepare(`
		SELECT p.id, p.name, p.description, c.name AS category,
			${price} AS priceCents, p.image_url AS imageUrl, p.image_storage_key AS imageStorageKey,
			(p.inventory_quantity > 0) AS available, p.release_date AS releaseDate,
			p.preorders_enabled AS preordersEnabled, p.preorders_players_only AS preordersPlayersOnly,
			p.regular_limit_enabled AS regularLimitEnabled, p.regular_limit_units AS regularLimitUnits,
			p.player_limit_enabled AS playerLimitEnabled, p.player_limit_units AS playerLimitUnits,
			p.purchase_limit_period AS purchaseLimitPeriod
		FROM products AS p JOIN categories AS c ON c.id = p.category_id
		WHERE p.id = ? AND p.status = 'active'
	`).get(id);
	if (!product) return null;
	const { imageStorageKey, ...publicProduct } = product;
	return { ...publicProduct, imageUrl: productImageUrl(product.imageUrl, imageStorageKey), available: Boolean(product.available), preordersEnabled: Boolean(product.preordersEnabled), preordersPlayersOnly: Boolean(product.preordersPlayersOnly), regularLimitEnabled: Boolean(product.regularLimitEnabled), playerLimitEnabled: Boolean(product.playerLimitEnabled) };
}

const STORE_TIME_ZONE = 'America/Chicago';
const storeDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: STORE_TIME_ZONE,
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
	hourCycle: 'h23',
});

function storeDateParts(date) {
	const parts = storeDateTimeFormatter.formatToParts(date);
	return Object.fromEntries(parts.filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]));
}

function storeMidnightUtc(year, month, day) {
	const targetDate = new Date(0);
	targetDate.setUTCFullYear(year, month - 1, day);
	targetDate.setUTCHours(0, 0, 0, 0);
	const target = targetDate.getTime();
	let guess = target;
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const parts = storeDateParts(new Date(guess));
		const representedDate = new Date(0);
		representedDate.setUTCFullYear(parts.year, parts.month - 1, parts.day);
		representedDate.setUTCHours(parts.hour, parts.minute, parts.second, 0);
		const adjustment = target - representedDate.getTime();
		if (!adjustment) break;
		guess += adjustment;
	}
	return new Date(guess).toISOString();
}

function addCalendarDays({ year, month, day }, amount) {
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	date.setUTCHours(0, 0, 0, 0);
	date.setUTCDate(date.getUTCDate() + amount);
	return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function calendarPeriodBounds(period, now) {
	const { year, month, day } = storeDateParts(now);
	let startDate;
	let endDate;
	if (period === 'monthly') {
		startDate = { year, month, day: 1 };
		endDate = month === 12 ? { year: year + 1, month: 1, day: 1 } : { year, month: month + 1, day: 1 };
	} else if (period === 'weekly') {
		const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
		startDate = addCalendarDays({ year, month, day }, -((weekday + 6) % 7));
		endDate = addCalendarDays(startDate, 7);
	} else {
		startDate = { year, month, day };
		endDate = addCalendarDays(startDate, 1);
	}
	return {
		start: storeMidnightUtc(startDate.year, startDate.month, startDate.day),
		end: storeMidnightUtc(endDate.year, endDate.month, endDate.day),
	};
}

export function quoteCart(db, items, userId = null, now = new Date()) {
	if (!Array.isArray(items) || items.length === 0) return { quote: null, errors: ['Add at least one product to your cart.'] };
	if (items.length > 50) return { quote: null, errors: ['A cart may contain no more than 50 products.'] };
	if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return { quote: null, errors: ['Quote time is invalid.'] };
	const quoteTime = new Date(now.getTime());
	const errors = [];
	const seen = new Set();
	for (const [index, item] of items.entries()) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			errors.push(`Cart item ${index + 1} must be an object.`);
			continue;
		}
		if (Object.keys(item).some((key) => !['productId', 'quantity', 'purchaseType'].includes(key))) {
			errors.push(`Cart item ${index + 1} contains unsupported fields.`);
		}
		if (item.purchaseType !== undefined && !['preorder', 'release_day'].includes(item.purchaseType)) errors.push(`Cart item ${index + 1} has an unsupported purchase type.`);
		if (!Number.isSafeInteger(item.productId) || item.productId < 1) {
			errors.push(`Cart item ${index + 1} must have a positive product ID.`);
		} else if (seen.has(item.productId)) {
			errors.push('A product may appear only once in the cart.');
		} else {
			seen.add(item.productId);
		}
		if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
			errors.push(`Cart item ${index + 1} must have a positive whole-number quantity.`);
		}
	}
	if (errors.length) return { quote: null, errors };

	return db.transaction(() => {
		const role = getEffectiveCustomerRole(db, userId);
		const price = role === 'player' ? 'COALESCE(p.player_price_cents, p.price_cents)' : 'p.price_cents';
		const placeholders = items.map(() => '?').join(', ');
		const products = db.prepare(`
			SELECT p.id, p.name, c.name AS category, ${price} AS priceCents,
				p.image_url AS imageUrl, p.image_storage_key AS imageStorageKey,
				p.status, p.inventory_quantity AS currentQuantity,
				p.release_date AS releaseDate, p.preorders_enabled AS preordersEnabled,
				p.preorders_players_only AS preordersPlayersOnly, p.planned_allocation AS plannedAllocation,
				p.preorder_allocation AS preorderAllocation, p.regular_limit_enabled AS regularLimitEnabled,
				p.regular_limit_units AS regularLimitUnits, p.player_limit_enabled AS playerLimitEnabled,
				p.player_limit_units AS playerLimitUnits, p.purchase_limit_period AS purchaseLimitPeriod
			FROM products p JOIN categories c ON c.id = p.category_id
			WHERE p.id IN (${placeholders})
		`).all(...items.map(({ productId }) => productId));
		const byId = new Map(products.map((product) => [product.id, product]));
		const quotedItems = [];
		let subtotalCents = 0;
		for (const { productId, quantity, purchaseType = 'release_day' } of items) {
			const product = byId.get(productId);
			if (!product || product.status !== 'active') {
				quotedItems.push({
					productId, quantity, name: null, category: null, imageUrl: null,
					priceCents: null, lineTotalCents: null, available: false,
					issue: 'This product is no longer available.',
				});
				continue;
			}
			const item = {
				name: product.name,
				category: product.category,
				priceCents: product.priceCents,
				imageUrl: productImageUrl(product.imageUrl, product.imageStorageKey),
				productId,
				quantity,
				...(purchaseType === 'preorder' ? { purchaseType: 'preorder' } : {}),
				lineTotalCents: null,
				available: false,
				issue: null,
			};
			const todayParts = storeDateParts(quoteTime);
			const today = `${todayParts.year}-${String(todayParts.month).padStart(2, '0')}-${String(todayParts.day).padStart(2, '0')}`;
			if ((product.regularLimitEnabled || product.playerLimitEnabled) && !userId) {
				item.issue = 'Log in to verify your purchase allowance.';
			} else if (purchaseType === 'preorder' && (!product.preordersEnabled || !product.releaseDate || product.releaseDate <= today)) {
				item.issue = 'Preorders are not currently available for this product.';
			} else if (purchaseType === 'preorder' && product.preordersPlayersOnly && role !== 'player') {
				item.issue = userId ? 'Preorders for this product are limited to Players.' : 'Log in as a Player to preorder this product.';
			} else if (purchaseType === 'release_day' && product.releaseDate && product.releaseDate > today) {
				item.issue = 'Release-day inventory is not available before the release date.';
			} else if (purchaseType === 'preorder' && !userId) {
				item.issue = 'Log in to verify preorder eligibility.';
			} else if (purchaseType === 'preorder' && product.preordersEnabled) {
				const committed = db.prepare("SELECT COALESCE(SUM(quantity), 0) AS units FROM committed_purchases WHERE product_id = ? AND purchase_type = 'preorder'").get(productId).units;
				if (committed + quantity > product.preorderAllocation) item.issue = 'The preorder allocation is no longer available.';
			} else if (purchaseType === 'release_day' && product.releaseDate && product.plannedAllocation !== null) {
				const committed = db.prepare("SELECT COALESCE(SUM(quantity), 0) AS units FROM committed_purchases WHERE product_id = ? AND purchase_type = 'release_day'").get(productId).units;
				const releaseAllocation = product.plannedAllocation - product.preorderAllocation;
				if (committed + quantity > releaseAllocation) item.issue = 'The release-day allocation is no longer available.';
				else if (product.currentQuantity === 0) item.issue = 'This product is out of stock.';
				else if (quantity > product.currentQuantity) item.issue = 'The requested quantity is no longer available.';
			} else if (product.currentQuantity === 0 && purchaseType === 'release_day') {
				item.issue = 'This product is out of stock.';
			} else if (purchaseType === 'release_day' && quantity > product.currentQuantity) {
				item.issue = 'The requested quantity is no longer available.';
			}
			if (!item.issue && userId && ((role === 'player' && product.playerLimitEnabled) || (role !== 'player' && product.regularLimitEnabled))) {
				const limit = role === 'player' ? product.playerLimitUnits : product.regularLimitUnits;
				let periodClause = '';
				const purchaseParams = [userId, productId];
				if (['daily', 'weekly', 'monthly'].includes(product.purchaseLimitPeriod)) {
					const { start, end } = calendarPeriodBounds(product.purchaseLimitPeriod, quoteTime);
					periodClause = 'AND committed_at >= ? AND committed_at < ?';
					purchaseParams.push(start, end);
				}
				const purchased = db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS units FROM committed_purchases
					WHERE account_id = ? AND product_id = ? ${periodClause}`).get(...purchaseParams).units;
				if (purchased + quantity > limit) item.issue = `This quantity exceeds your ${product.purchaseLimitPeriod} purchase limit. You may purchase ${Math.max(0, limit - purchased)} more unit(s).`;
			}
			if (!item.issue && (!Number.isSafeInteger(item.priceCents) || item.priceCents < 0)) {
				errors.push(`The current price for ${product.name} cannot be quoted safely.`);
			} else if (!item.issue) {
				const lineTotalCents = item.priceCents * quantity;
				if (!Number.isSafeInteger(lineTotalCents) || !Number.isSafeInteger(subtotalCents + lineTotalCents)) {
					errors.push('The cart total is too large to quote safely.');
				} else {
					item.lineTotalCents = lineTotalCents;
					item.available = true;
					subtotalCents += lineTotalCents;
				}
			}
			quotedItems.push(item);
		}
		if (errors.length) return { quote: null, errors };
		return {
			quote: {
				items: quotedItems,
				subtotalCents,
				canCheckout: quotedItems.every(({ available }) => available),
			},
			errors: [],
		};
	}).deferred();
}

export function getEffectiveCustomerRole(db, userId) {
	if (!userId) return 'regular';
	return db.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role ?? 'regular';
}

export function getInventoryDashboard(db, filters = {}, { playerPrice = false } = {}) {
	const where = [];
	const params = {};
	if (filters.search) {
		where.push("(lower(p.name) LIKE lower(@search) ESCAPE '\\' OR lower(p.sku) LIKE lower(@search) ESCAPE '\\')");
		params.search = escapedLike(filters.search);
	}
	if (filters.categoryId !== null && filters.categoryId !== undefined) {
		where.push('p.category_id = @categoryId');
		params.categoryId = filters.categoryId;
	}
	if (filters.availability === 'in_stock') where.push('p.inventory_quantity > 0');
	if (filters.availability === 'out_of_stock') where.push('p.inventory_quantity = 0');
	if (filters.lowStock) where.push('p.inventory_quantity <= p.low_stock_threshold');
	if (filters.status) {
		where.push('p.status = @status');
		params.status = filters.status;
	}
	if (!filters.status) where.push("p.status != 'archived'");
	const playerColumn = playerPrice ? ', p.player_price_cents AS playerPriceCents' : '';
	const list = db.prepare(`SELECT p.id, p.sku, p.name, p.description, p.category_id AS categoryId,
		c.name AS category, p.price_cents AS priceCents${playerColumn}, p.inventory_quantity AS quantity,
		p.low_stock_threshold AS lowStockThreshold, p.status,
		p.image_url AS imageUrl, p.image_storage_key AS imageStorageKey, p.updated_at AS updatedAt,
		p.regular_limit_enabled AS regularLimitEnabled, p.regular_limit_units AS regularLimitUnits,
		p.player_limit_enabled AS playerLimitEnabled, p.player_limit_units AS playerLimitUnits,
		p.purchase_limit_period AS purchaseLimitPeriod, p.preorders_enabled AS preordersEnabled,
		p.preorders_players_only AS preordersPlayersOnly, p.release_date AS releaseDate,
		p.planned_allocation AS plannedAllocation, p.preorder_allocation AS preorderAllocation
		FROM products p JOIN categories c ON c.id = p.category_id
		${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.name COLLATE NOCASE`).all(params);
	const summary = db.prepare(`SELECT COUNT(*) AS totalProducts,
		COALESCE(SUM(inventory_quantity), 0) AS unitsInStock,
		SUM(CASE WHEN inventory_quantity <= low_stock_threshold THEN 1 ELSE 0 END) AS lowStockProducts,
		SUM(CASE WHEN inventory_quantity = 0 THEN 1 ELSE 0 END) AS outOfStockProducts,
		SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draftProducts,
		SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeProducts,
		SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archivedProducts FROM products`).get();
	return { products: list.map(({ imageStorageKey, ...product }) => ({ ...product, imageUrl: productImageUrl(product.imageUrl, imageStorageKey), regularLimitEnabled: Boolean(product.regularLimitEnabled), playerLimitEnabled: Boolean(product.playerLimitEnabled), preordersEnabled: Boolean(product.preordersEnabled), preordersPlayersOnly: Boolean(product.preordersPlayersOnly), releaseDayAllocation: product.plannedAllocation === null ? null : product.plannedAllocation - product.preorderAllocation })), summary };
}

function assertProductFields(fields) {
	if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return ['Provide product fields.'];
	const allowed = new Set(['sku', 'name', 'description', 'categoryId', 'priceCents', 'playerPriceCents', 'lowStockThreshold', 'imageUrl',
		'regularLimitEnabled', 'regularLimitUnits', 'playerLimitEnabled', 'playerLimitUnits', 'purchaseLimitPeriod',
		'preordersEnabled', 'preordersPlayersOnly', 'releaseDate', 'plannedAllocation', 'preorderAllocation']);
	if (Object.keys(fields).some((key) => !allowed.has(key))) return ['Product contains unsupported fields.'];
	const errors = [];
	if (Object.hasOwn(fields, 'sku')) {
		if (typeof fields.sku !== 'string') errors.push('SKU must be text.');
		else {
			const sku = fields.sku.trim().normalize('NFKC').toUpperCase();
			if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(sku)) errors.push('SKU must be 1–64 valid ASCII characters.');
			else fields.sku = sku;
		}
	}
	for (const key of ['name', 'description']) {
		if (Object.hasOwn(fields, key)) {
			if (typeof fields[key] !== 'string' || !fields[key].trim()) errors.push(`${key === 'name' ? 'Name' : 'Description'} is required.`);
			else fields[key] = fields[key].trim();
		}
	}
	if (Object.hasOwn(fields, 'categoryId') && (!Number.isSafeInteger(fields.categoryId) || fields.categoryId < 1)) errors.push('Category ID must be a positive integer.');
	if (Object.hasOwn(fields, 'imageUrl')) fields.imageUrl = typeof fields.imageUrl === 'string' && !fields.imageUrl.trim() ? null : fields.imageUrl;
	for (const key of ['priceCents', 'playerPriceCents', 'lowStockThreshold']) {
		if (Object.hasOwn(fields, key) && !(key !== 'lowStockThreshold' && fields[key] === null)
			&& (!Number.isSafeInteger(fields[key]) || fields[key] < 0)) errors.push(`${key} must be a nonnegative integer or null for prices.`);
	}
	for (const key of ['regularLimitEnabled', 'playerLimitEnabled', 'preordersEnabled', 'preordersPlayersOnly']) {
		if (Object.hasOwn(fields, key) && typeof fields[key] !== 'boolean') errors.push(`${key} must be true or false.`);
	}
	for (const key of ['regularLimitUnits', 'playerLimitUnits']) {
		if (Object.hasOwn(fields, key) && fields[key] !== null && (!Number.isSafeInteger(fields[key]) || fields[key] < 1)) errors.push(`${key} must be a positive whole number or null.`);
	}
	for (const key of ['plannedAllocation', 'preorderAllocation']) {
		if (Object.hasOwn(fields, key) && fields[key] !== null && (!Number.isSafeInteger(fields[key]) || fields[key] < 0)) errors.push(`${key} must be a nonnegative whole number or null.`);
	}
	if (Object.hasOwn(fields, 'purchaseLimitPeriod') && !['release', 'lifetime', 'daily', 'weekly', 'monthly'].includes(fields.purchaseLimitPeriod)) errors.push('Purchase limit period is invalid.');
	if (Object.hasOwn(fields, 'releaseDate') && fields.releaseDate !== null && (typeof fields.releaseDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fields.releaseDate) || Number.isNaN(Date.parse(`${fields.releaseDate}T00:00:00Z`)) || new Date(`${fields.releaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== fields.releaseDate)) errors.push('Release date must be a valid calendar date.');
	if (Object.hasOwn(fields, 'imageUrl')) {
		if (fields.imageUrl !== null && typeof fields.imageUrl !== 'string') errors.push('Image URL must be text or null.');
		else if (typeof fields.imageUrl === 'string') {
			const value = fields.imageUrl.trim();
			if (value.length > 2048) errors.push('Image URL is too long.');
			else if (value) {
				try {
					const url = new URL(value);
					const allowedHosts = (process.env.PRODUCT_IMAGE_ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
					if (url.protocol !== 'https:' || url.username || url.password || !allowedHosts.includes(url.hostname.toLowerCase())) errors.push('Image URL must use HTTPS and an approved image host.');
					else fields.imageUrl = value;
				} catch {
					errors.push('Image URL must be a valid approved HTTPS URL.');
				}
			} else fields.imageUrl = null;
		}
	}
	return errors;
}

function resolvePurchaseSettings(fields, current = null) {
	const limitUnits = (flag, units, column) => Object.hasOwn(fields, units)
		? fields[units]
		: Object.hasOwn(fields, flag) && !fields[flag] ? null : current?.[column] ?? null;
	const regularLimitEnabled = Object.hasOwn(fields, 'regularLimitEnabled')
		? fields.regularLimitEnabled
		: Boolean(current?.regular_limit_enabled);
	const playerLimitEnabled = Object.hasOwn(fields, 'playerLimitEnabled')
		? fields.playerLimitEnabled
		: Boolean(current?.player_limit_enabled);
	const preordersEnabled = Object.hasOwn(fields, 'preordersEnabled')
		? fields.preordersEnabled
		: Boolean(current?.preorders_enabled);
	const settings = {
		regular_limit_enabled: Number(regularLimitEnabled),
		regular_limit_units: limitUnits('regularLimitEnabled', 'regularLimitUnits', 'regular_limit_units'),
		player_limit_enabled: Number(playerLimitEnabled),
		player_limit_units: limitUnits('playerLimitEnabled', 'playerLimitUnits', 'player_limit_units'),
		purchase_limit_period: fields.purchaseLimitPeriod ?? current?.purchase_limit_period ?? 'release',
		preorders_enabled: Number(preordersEnabled),
		preorders_players_only: Object.hasOwn(fields, 'preordersPlayersOnly')
			? Number(fields.preordersPlayersOnly)
			: Object.hasOwn(fields, 'preordersEnabled') && !preordersEnabled ? 0 : Number(Boolean(current?.preorders_players_only)),
		release_date: Object.hasOwn(fields, 'releaseDate') ? fields.releaseDate : current?.release_date ?? null,
		planned_allocation: Object.hasOwn(fields, 'plannedAllocation')
			? fields.plannedAllocation
			: Object.hasOwn(fields, 'preordersEnabled') && !preordersEnabled ? null : current?.planned_allocation ?? null,
		preorder_allocation: Object.hasOwn(fields, 'preorderAllocation')
			? fields.preorderAllocation
			: Object.hasOwn(fields, 'preordersEnabled') && !preordersEnabled ? null : current?.preorder_allocation ?? null,
	};
	const errors = [];
	if ((settings.regular_limit_enabled && settings.regular_limit_units === null)
		|| (!settings.regular_limit_enabled && settings.regular_limit_units !== null)
		|| (settings.player_limit_enabled && settings.player_limit_units === null)
		|| (!settings.player_limit_enabled && settings.player_limit_units !== null)) {
		errors.push('Enabled purchase limits require a positive maximum; disabled limits must not have a maximum.');
	}
	if (settings.preorders_enabled && (!settings.release_date || settings.planned_allocation === null
		|| settings.preorder_allocation === null || settings.preorder_allocation > settings.planned_allocation)) {
		errors.push('Preorders require a release date and valid allocations not exceeding the total.');
	}
	if (!settings.preorders_enabled && (settings.preorders_players_only
		|| settings.planned_allocation !== null || settings.preorder_allocation !== null)) {
		errors.push('Disable Player-only preorder and clear allocations when preorders are disabled.');
	}
	return { settings, errors };
}

function readActor(db, actorId) {
	return db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(actorId) ?? null;
}

function permits(db, actor, key) {
	if (!actor) return false;
	const def = db.prepare('SELECT category FROM permissions WHERE permission_key = ?').get(key);
	if (!def) return false;
	if (actor.role === 'super_admin') return true;
	if (actor.role === 'owner') return def.category !== 'super_admin';
	return actor.role === 'administrator' && Boolean(db.prepare('SELECT 1 FROM user_permissions WHERE user_id = ? AND permission_key = ?').get(actor.id, key));
}

function writeAudit(db, actor, targetType, targetId, action, before, after) {
	const targetColumn = targetType ? `target_${targetType}_id` : null;
	db.prepare(`INSERT INTO audit_logs (actor_type, actor_user_id, actor_label, ${targetColumn || 'target_user_id'}, action, before_json, after_json, created_at)
		VALUES ('user', ?, ?, ?, ?, ?, ?, ?)`).run(actor.id, actor.username, targetId, action,
		before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after), new Date().toISOString());
}

export function createProduct(db, fields, actorId) {
	const errors = assertProductFields(fields);
	if (errors.length) return { errors, status: 422 };
	const { settings, errors: settingsErrors } = resolvePurchaseSettings(fields);
	if (settingsErrors.length) return { errors: settingsErrors, status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!permits(db, actor, 'inventory.products.add')) return { errors: ['You do not have permission to add products.'], status: actor ? 403 : 401 };
		if (Object.hasOwn(fields, 'priceCents') && !permits(db, actor, 'pricing.regular.change')) return { errors: ['You cannot change Regular prices.'], status: 403 };
		if (Object.hasOwn(fields, 'playerPriceCents') && !permits(db, actor, 'pricing.player.change')) return { errors: ['You cannot change Player prices.'], status: 403 };
		if ((Object.hasOwn(fields, 'lowStockThreshold') || Object.hasOwn(fields, 'imageUrl'))
			&& !permits(db, actor, 'inventory.products.edit')) return { errors: ['You do not have permission to edit product information.'], status: 403 };
		if (['regularLimitEnabled', 'regularLimitUnits', 'playerLimitEnabled', 'playerLimitUnits', 'purchaseLimitPeriod']
			.some((key) => Object.hasOwn(fields, key)) && !permits(db, actor, 'preorders.limits.set')) {
			return { errors: ['You do not have permission to configure purchase limits.'], status: 403 };
		}
		if (['preordersEnabled', 'preordersPlayersOnly', 'releaseDate', 'plannedAllocation', 'preorderAllocation']
			.some((key) => Object.hasOwn(fields, key)) && !permits(db, actor, 'preorders.allocations.manage')) {
			return { errors: ['You do not have permission to manage preorder settings.'], status: 403 };
		}
		if (!fields.sku || !fields.name || !fields.description || !fields.categoryId) return { errors: ['SKU, name, description, and category are required.'], status: 422 };
		if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(fields.categoryId)) return { errors: ['Category does not exist.'], status: 422 };
		const timestamp = new Date().toISOString();
		const result = db.prepare(`INSERT INTO products (sku, name, description, category_id, price_cents, player_price_cents,
			inventory_quantity, low_stock_threshold, status, image_url, regular_limit_enabled, regular_limit_units,
			player_limit_enabled, player_limit_units, purchase_limit_period, preorders_enabled, preorders_players_only,
			release_date, planned_allocation, preorder_allocation, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
			fields.sku, fields.name, fields.description, fields.categoryId, fields.priceCents ?? null,
			fields.playerPriceCents ?? null, fields.lowStockThreshold ?? 5, fields.imageUrl ?? null,
			settings.regular_limit_enabled, settings.regular_limit_units, settings.player_limit_enabled,
			settings.player_limit_units, settings.purchase_limit_period, settings.preorders_enabled,
			settings.preorders_players_only, settings.release_date, settings.planned_allocation,
			settings.preorder_allocation, timestamp, timestamp);
		const product = getInventoryProduct(db, result.lastInsertRowid);
		writeAudit(db, actor, 'product', product.id, 'product.created', null, {
			sku: product.sku,
			status: product.status,
			purchaseLimits: {
				regularEnabled: Boolean(settings.regular_limit_enabled),
				regularUnits: settings.regular_limit_units,
				playerEnabled: Boolean(settings.player_limit_enabled),
				playerUnits: settings.player_limit_units,
				period: settings.purchase_limit_period,
			},
			preorders: {
				enabled: Boolean(settings.preorders_enabled),
				playersOnly: Boolean(settings.preorders_players_only),
				releaseDate: settings.release_date,
				plannedAllocation: settings.planned_allocation,
				preorderAllocation: settings.preorder_allocation,
			},
		});
		if (settings.regular_limit_enabled || settings.player_limit_enabled || settings.purchase_limit_period !== 'release') {
			writeAudit(db, actor, 'product', product.id, 'product.purchase_limits.changed', null, {
				regularLimitEnabled: Boolean(settings.regular_limit_enabled),
				regularLimitUnits: settings.regular_limit_units,
				playerLimitEnabled: Boolean(settings.player_limit_enabled),
				playerLimitUnits: settings.player_limit_units,
				period: settings.purchase_limit_period,
			});
		}
		if (settings.preorders_enabled || settings.preorders_players_only || settings.release_date
			|| settings.planned_allocation !== null || settings.preorder_allocation !== null) {
			writeAudit(db, actor, 'product', product.id, 'product.preorder_settings.changed', null, {
				enabled: Boolean(settings.preorders_enabled),
				playersOnly: Boolean(settings.preorders_players_only),
				releaseDate: settings.release_date,
				plannedAllocation: settings.planned_allocation,
				preorderAllocation: settings.preorder_allocation,
			});
		}
		return { product, errors: [], status: 201 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { errors: ['SKU is already in use.'], status: 409 };
		if (error.code === 'SQLITE_CONSTRAINT_CHECK') return { errors: ['Product fields do not satisfy the catalog constraints.'], status: 422 };
		throw error;
	}
}

export function getInventoryProduct(db, id, { playerPrice = false } = {}) {
	const extra = playerPrice ? ', p.player_price_cents AS playerPriceCents' : '';
	const product = db.prepare(`SELECT p.id, p.sku, p.name, p.description, p.category_id AS categoryId,
		c.name AS category, p.price_cents AS priceCents${extra}, p.inventory_quantity AS quantity,
		p.low_stock_threshold AS lowStockThreshold, p.status, p.image_url AS imageUrl, p.image_storage_key AS imageStorageKey,
		p.updated_at AS updatedAt, p.regular_limit_enabled AS regularLimitEnabled, p.regular_limit_units AS regularLimitUnits,
		p.player_limit_enabled AS playerLimitEnabled, p.player_limit_units AS playerLimitUnits,
		p.purchase_limit_period AS purchaseLimitPeriod, p.preorders_enabled AS preordersEnabled,
		p.preorders_players_only AS preordersPlayersOnly, p.release_date AS releaseDate,
		p.planned_allocation AS plannedAllocation, p.preorder_allocation AS preorderAllocation
		FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?`).get(id) ?? null;
	if (!product) return null;
	const { imageStorageKey, ...inventoryProduct } = product;
	return { ...inventoryProduct, imageUrl: productImageUrl(product.imageUrl, imageStorageKey), regularLimitEnabled: Boolean(product.regularLimitEnabled), playerLimitEnabled: Boolean(product.playerLimitEnabled), preordersEnabled: Boolean(product.preordersEnabled), preordersPlayersOnly: Boolean(product.preordersPlayersOnly), releaseDayAllocation: product.plannedAllocation === null ? null : product.plannedAllocation - product.preorderAllocation };
}

export function getProductImageRecord(db, key) {
	if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
	return db.prepare(`SELECT id, status, image_mime_type AS mimeType, image_size_bytes AS sizeBytes
		FROM products WHERE image_storage_key = ?`).get(key) ?? null;
}

export function getStoredProductImageKey(db, id) {
	return db.prepare('SELECT image_storage_key AS key FROM products WHERE id = ?').get(id)?.key ?? null;
}

function productImageWriteAuthorization(db, actor, product) {
	if (permits(db, actor, 'inventory.products.edit')) return true;
	if (!product.image_storage_key && !product.image_url && permits(db, actor, 'inventory.products.add')) {
		return Boolean(db.prepare(`SELECT 1 FROM audit_logs
			WHERE target_product_id = ? AND actor_user_id = ? AND action = 'product.created' LIMIT 1`).get(product.id, actor.id));
	}
	return false;
}

export function canUploadProductImage(db, id, actorId) {
	const actor = readActor(db, actorId);
	if (!actor) return { errors: ['You need to log in.'], status: 401 };
	const product = db.prepare('SELECT id, image_url, image_storage_key FROM products WHERE id = ?').get(id);
	if (!product) return { errors: ['Product not found.'], status: 404 };
	if (!productImageWriteAuthorization(db, actor, product)) return { errors: ['You do not have permission to change this product image.'], status: 403 };
	return { errors: [], status: 200 };
}

export function saveProductImage(db, id, image, actorId) {
	if (!image || !/^[a-f0-9]{64}$/.test(image.key) || !['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType)
		|| !Number.isSafeInteger(image.sizeBytes) || image.sizeBytes < 1 || image.sizeBytes > 5_242_880) {
		return { errors: ['Processed image metadata is invalid.'], status: 422 };
	}
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!actor) return { errors: ['You need to log in.'], status: 401 };
		const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
		if (!existing) return { errors: ['Product not found.'], status: 404 };
		if (!productImageWriteAuthorization(db, actor, existing)) return { errors: ['You do not have permission to change this product image.'], status: 403 };
		const beforeKey = existing.image_storage_key;
		const before = existing.image_storage_key ? { kind: 'upload', mimeType: existing.image_mime_type, sizeBytes: existing.image_size_bytes }
			: existing.image_url ? { kind: 'external' } : null;
		const timestamp = new Date().toISOString();
		db.prepare(`UPDATE products SET image_url = NULL, image_storage_key = ?, image_mime_type = ?,
			image_size_bytes = ?, updated_at = ? WHERE id = ?`).run(image.key, image.mimeType, image.sizeBytes, timestamp, id);
		writeAudit(db, actor, 'product', id, 'product.image.uploaded', before, { kind: 'upload', mimeType: image.mimeType, sizeBytes: image.sizeBytes });
		return { product: getInventoryProduct(db, id, { playerPrice: permits(db, actor, 'pricing.player.change') }), oldImageKey: beforeKey, errors: [], status: 200 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { errors: ['Image key is already in use.'], status: 409 };
		if (error.code === 'SQLITE_CONSTRAINT_CHECK') return { errors: ['Image metadata is invalid.'], status: 422 };
		throw error;
	}
}

export function clearProductImage(db, id, actorId) {
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!actor) return { errors: ['You need to log in.'], status: 401 };
		const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
		if (!existing) return { errors: ['Product not found.'], status: 404 };
		if (!permits(db, actor, 'inventory.products.edit')) return { errors: ['You do not have permission to remove this product image.'], status: 403 };
		if (!existing.image_storage_key && !existing.image_url) return { errors: ['Product has no image to remove.'], status: 422 };
		const before = existing.image_storage_key ? { kind: 'upload', mimeType: existing.image_mime_type, sizeBytes: existing.image_size_bytes }
			: { kind: 'external' };
		const timestamp = new Date().toISOString();
		db.prepare(`UPDATE products SET image_url = NULL, image_storage_key = NULL, image_mime_type = NULL,
			image_size_bytes = NULL, updated_at = ? WHERE id = ?`).run(timestamp, id);
		writeAudit(db, actor, 'product', id, 'product.image.removed', before, null);
		return { product: getInventoryProduct(db, id, { playerPrice: permits(db, actor, 'pricing.player.change') }), oldImageKey: existing.image_storage_key, errors: [], status: 200 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_CHECK') return { errors: ['Product fields do not satisfy the catalog constraints.'], status: 422 };
		throw error;
	}
}

export function updateProduct(db, id, fields, actorId) {
	const errors = assertProductFields(fields);
	if (errors.length) return { errors, status: 422 };
	if (!Object.keys(fields).length) return { errors: ['Provide at least one product field to update.'], status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!actor) return { errors: ['You need to log in.'], status: 401 };
		const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
		if (!existing) return { errors: ['Product not found.'], status: 404 };
		const imageUrlChanged = Object.hasOwn(fields, 'imageUrl') && fields.imageUrl !== existing.image_url;
		const limitFields = ['regularLimitEnabled', 'regularLimitUnits', 'playerLimitEnabled', 'playerLimitUnits', 'purchaseLimitPeriod'];
		const preorderFields = ['preordersEnabled', 'preordersPlayersOnly', 'releaseDate', 'plannedAllocation', 'preorderAllocation'];
		const hasLimitFields = limitFields.some((key) => Object.hasOwn(fields, key));
		const hasPreorderFields = preorderFields.some((key) => Object.hasOwn(fields, key));
		const restricted = new Set(['sku', 'name', 'description', 'lowStockThreshold', 'imageUrl']);
		const editsMetadata = Object.keys(fields).some((key) => restricted.has(key)
			&& !(key === 'sku' && fields.sku === existing.sku)
			&& !(key === 'name' && fields.name === existing.name)
			&& !(key === 'description' && fields.description === existing.description)
			&& !(key === 'lowStockThreshold' && fields.lowStockThreshold === existing.low_stock_threshold)
			&& !(key === 'imageUrl' && fields.imageUrl === existing.image_url));
		if (editsMetadata && !permits(db, actor, 'inventory.products.edit')) return { errors: ['You do not have permission to edit product information.'], status: 403 };
		if (Object.hasOwn(fields, 'categoryId') && fields.categoryId !== existing.category_id && !permits(db, actor, 'inventory.categories.manage')) return { errors: ['You do not have permission to change product categories.'], status: 403 };
		if (Object.hasOwn(fields, 'priceCents') && !permits(db, actor, 'pricing.regular.change')) return { errors: ['You cannot change Regular prices.'], status: 403 };
		if (Object.hasOwn(fields, 'playerPriceCents') && !permits(db, actor, 'pricing.player.change')) return { errors: ['You cannot change Player prices.'], status: 403 };
		if (hasLimitFields && !permits(db, actor, 'preorders.limits.set')) return { errors: ['You do not have permission to configure purchase limits.'], status: 403 };
		if (hasPreorderFields && !permits(db, actor, 'preorders.allocations.manage')) return { errors: ['You do not have permission to manage preorder settings.'], status: 403 };
		if (Object.hasOwn(fields, 'categoryId') && !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(fields.categoryId)) return { errors: ['Category does not exist.'], status: 422 };
		const { settings: purchaseSettings, errors: purchaseSettingsErrors } = resolvePurchaseSettings(fields, existing);
		if (purchaseSettingsErrors.length) return { errors: purchaseSettingsErrors, status: 422 };
		const next = { ...existing, sku: fields.sku ?? existing.sku, name: fields.name ?? existing.name,
			description: fields.description ?? existing.description, category_id: fields.categoryId ?? existing.category_id,
			price_cents: Object.hasOwn(fields, 'priceCents') ? fields.priceCents : existing.price_cents,
			player_price_cents: Object.hasOwn(fields, 'playerPriceCents') ? fields.playerPriceCents : existing.player_price_cents,
			low_stock_threshold: fields.lowStockThreshold ?? existing.low_stock_threshold,
			image_url: Object.hasOwn(fields, 'imageUrl') ? fields.imageUrl : existing.image_url,
			image_storage_key: imageUrlChanged ? null : existing.image_storage_key,
			image_mime_type: imageUrlChanged ? null : existing.image_mime_type,
			image_size_bytes: imageUrlChanged ? null : existing.image_size_bytes,
			...purchaseSettings };
		const timestamp = new Date().toISOString();
		db.prepare(`UPDATE products SET sku=?, name=?, description=?, category_id=?, price_cents=?, player_price_cents=?,
			low_stock_threshold=?, image_url=?, image_storage_key=?, image_mime_type=?, image_size_bytes=?,
			regular_limit_enabled=?, regular_limit_units=?, player_limit_enabled=?, player_limit_units=?, purchase_limit_period=?,
			preorders_enabled=?, preorders_players_only=?, release_date=?, planned_allocation=?, preorder_allocation=?, updated_at=? WHERE id=?`).run(next.sku, next.name, next.description, next.category_id,
			next.price_cents, next.player_price_cents, next.low_stock_threshold, next.image_url, next.image_storage_key,
			next.image_mime_type, next.image_size_bytes, next.regular_limit_enabled, next.regular_limit_units,
			next.player_limit_enabled, next.player_limit_units, next.purchase_limit_period, next.preorders_enabled,
			next.preorders_players_only, next.release_date, next.planned_allocation, next.preorder_allocation, timestamp, id);
		const after = { sku: next.sku, name: next.name, description: next.description, categoryId: next.category_id,
			priceCents: next.price_cents, playerPriceCents: next.player_price_cents, lowStockThreshold: next.low_stock_threshold, imageUrl: next.image_url };
		const before = { sku: existing.sku, name: existing.name, description: existing.description, categoryId: existing.category_id,
			priceCents: existing.price_cents, playerPriceCents: existing.player_price_cents, lowStockThreshold: existing.low_stock_threshold, imageUrl: existing.image_url };
		writeAudit(db, actor, 'product', id, 'product.updated', before, after);
		if (Object.hasOwn(fields, 'priceCents')) writeAudit(db, actor, 'product', id, 'product.price.changed', { priceCents: existing.price_cents }, { priceCents: next.price_cents });
		if (Object.hasOwn(fields, 'playerPriceCents')) writeAudit(db, actor, 'product', id, 'product.player_price.changed', { playerPriceCents: existing.player_price_cents }, { playerPriceCents: next.player_price_cents });
		if (Object.hasOwn(fields, 'categoryId')) writeAudit(db, actor, 'product', id, 'product.category.changed', { categoryId: existing.category_id }, { categoryId: next.category_id });
		if (hasLimitFields) writeAudit(db, actor, 'product', id, 'product.purchase_limits.changed', { regularLimitEnabled: Boolean(existing.regular_limit_enabled), regularLimitUnits: existing.regular_limit_units, playerLimitEnabled: Boolean(existing.player_limit_enabled), playerLimitUnits: existing.player_limit_units, period: existing.purchase_limit_period }, { regularLimitEnabled: Boolean(next.regular_limit_enabled), regularLimitUnits: next.regular_limit_units, playerLimitEnabled: Boolean(next.player_limit_enabled), playerLimitUnits: next.player_limit_units, period: next.purchase_limit_period });
		if (hasPreorderFields) writeAudit(db, actor, 'product', id, 'product.preorder_settings.changed', { enabled: Boolean(existing.preorders_enabled), playersOnly: Boolean(existing.preorders_players_only), releaseDate: existing.release_date, plannedAllocation: existing.planned_allocation, preorderAllocation: existing.preorder_allocation }, { enabled: Boolean(next.preorders_enabled), playersOnly: Boolean(next.preorders_players_only), releaseDate: next.release_date, plannedAllocation: next.planned_allocation, preorderAllocation: next.preorder_allocation });
		return { product: getInventoryProduct(db, id, { playerPrice: permits(db, actor, 'pricing.player.change') }),
			oldImageKey: imageUrlChanged ? existing.image_storage_key : null,
			errors: [], status: 200 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { errors: ['SKU is already in use.'], status: 409 };
		if (error.code === 'SQLITE_CONSTRAINT_CHECK') return { errors: ['Product fields do not satisfy the catalog constraints.'], status: 422 };
		throw error;
	}
}

export function changeProductStatus(db, id, action, actorId) {
	const transitions = { publish: ['draft', 'active'], archive: ['active', 'archived'], restore: ['archived', 'draft'] };
	if (!Object.hasOwn(transitions, action)) return { errors: ['Unsupported product status action.'], status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!actor) return { errors: ['You need to log in.'], status: 401 };
		const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
		if (!product) return { errors: ['Product not found.'], status: 404 };
		const required = action === 'archive' ? 'inventory.products.delete' : 'inventory.products.edit';
		if (!permits(db, actor, required)) return { errors: ['You do not have permission to change this product status.'], status: 403 };
		const [from, to] = transitions[action];
		if (product.status !== from) return { errors: [`Only ${from} products can be ${action === 'publish' ? 'published' : `${action}d`}.`], status: 422 };
		if (action === 'publish' && (product.price_cents === null || !Number.isSafeInteger(product.price_cents) || product.price_cents < 0)) return { errors: ['A valid Regular price is required before publication.'], status: 422 };
		const timestamp = new Date().toISOString();
		db.prepare('UPDATE products SET status = ?, updated_at = ? WHERE id = ?').run(to, timestamp, id);
		const actionKey = { publish: 'product.published', archive: 'product.archived', restore: 'product.restored' }[action];
		writeAudit(db, actor, 'product', id, actionKey, { status: from }, { status: to });
		return { product: getInventoryProduct(db, id, { playerPrice: permits(db, actor, 'pricing.player.change') }), errors: [], status: 200 };
	});
	return apply.immediate();
}

export function adjustInventory(db, id, delta, reason, actorId) {
	if (!Number.isSafeInteger(delta) || delta === 0 || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) return { errors: ['Adjustment must be a nonzero integer with a reason of 1–500 characters.'], status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!permits(db, actor, 'inventory.view') || !permits(db, actor, 'inventory.quantities.adjust')) return { errors: ['Inventory view and quantity-adjustment permissions are required.'], status: actor ? 403 : 401 };
		const product = db.prepare('SELECT id, inventory_quantity FROM products WHERE id = ?').get(id);
		if (!product) return { errors: ['Product not found.'], status: 404 };
		const resulting = product.inventory_quantity + delta;
		if (!Number.isSafeInteger(resulting) || resulting < 0) return { errors: ['Adjustment would result in negative inventory.'], status: 422 };
		const timestamp = new Date().toISOString();
		db.prepare('UPDATE products SET inventory_quantity = ?, updated_at = ? WHERE id = ?').run(resulting, timestamp, id);
		db.prepare(`INSERT INTO inventory_adjustments (product_id, previous_quantity, adjustment_amount,
			resulting_quantity, reason, actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, product.inventory_quantity, delta, resulting, reason.trim(), actor.id, timestamp);
		writeAudit(db, actor, 'product', id, 'inventory.adjusted', { previousQuantity: product.inventory_quantity }, { adjustment: delta, resultingQuantity: resulting, reason: reason.trim() });
		return { quantity: resulting, errors: [], status: 200 };
	});
	return apply.immediate();
}

export function getInventoryHistory(db, id) {
	return db.prepare(`SELECT id, previous_quantity AS previousQuantity, adjustment_amount AS adjustment,
		resulting_quantity AS resultingQuantity, reason, actor_user_id AS actorUserId, created_at AS createdAt
		FROM inventory_adjustments WHERE product_id = ? ORDER BY id DESC`).all(id);
}

export function createCategory(db, name, actorId) {
	if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) return { errors: ['Category name is required and must be at most 100 characters.'], status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!permits(db, actor, 'inventory.categories.manage')) return { errors: ['You do not have permission to manage categories.'], status: actor ? 403 : 401 };
		const result = db.prepare('INSERT INTO categories (name) VALUES (?)').run(name.trim());
		const category = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(result.lastInsertRowid);
		writeAudit(db, actor, 'category', category.id, 'category.created', null, { name: category.name });
		return { category, errors: [], status: 201 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { errors: ['Category name is already in use.'], status: 409 };
		throw error;
	}
}

export function updateCategory(db, id, name, actorId) {
	if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) return { errors: ['Category name is required and must be at most 100 characters.'], status: 422 };
	const apply = db.transaction(() => {
		const actor = readActor(db, actorId);
		if (!permits(db, actor, 'inventory.categories.manage')) return { errors: ['You do not have permission to manage categories.'], status: actor ? 403 : 401 };
		const category = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(id);
		if (!category) return { errors: ['Category not found.'], status: 404 };
		db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name.trim(), id);
		const updated = { id, name: name.trim() };
		writeAudit(db, actor, 'category', id, 'category.updated', { name: category.name }, { name: updated.name });
		return { category: updated, errors: [], status: 200 };
	});
	try { return apply.immediate(); } catch (error) {
		if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { errors: ['Category name is already in use.'], status: 409 };
		throw error;
	}
}
