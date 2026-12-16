export const GUEST_CART_STORAGE_KEY = 'sapos.cart.guest';
export const MAX_CART_LINES = 50;

function isPositiveSafeInteger(value) {
	return Number.isSafeInteger(value) && value > 0;
}

export function cartStorageKey(userId = null) {
	if (userId === null || userId === undefined) return GUEST_CART_STORAGE_KEY;
	if (!isPositiveSafeInteger(userId)) throw new TypeError('Customer ID must be a positive safe integer.');
	return `sapos.cart.customer.${userId}`;
}

export function normalizeCartItems(items) {
	if (!Array.isArray(items)) throw new TypeError('Saved cart data must be an array.');
	const combined = new Map();
	for (const item of items) {
		if (!item || typeof item !== 'object' || Array.isArray(item)
			|| Object.keys(item).some((key) => !['productId', 'quantity', 'purchaseType'].includes(key))
			|| (item.purchaseType !== undefined && !['preorder', 'release_day'].includes(item.purchaseType))
			|| !isPositiveSafeInteger(item.productId)
			|| !isPositiveSafeInteger(item.quantity)) {
			throw new TypeError('Saved cart data contains an invalid product or quantity.');
		}
		const existing = combined.get(item.productId);
		const quantity = (existing?.quantity || 0) + item.quantity;
		if (!Number.isSafeInteger(quantity)) throw new TypeError('Saved cart quantity is too large.');
		if (existing && existing.purchaseType !== (item.purchaseType || 'release_day')) throw new TypeError('A product cannot be in the cart as both a preorder and a release-day purchase.');
		combined.set(item.productId, { quantity, purchaseType: item.purchaseType || existing?.purchaseType || 'release_day' });
	}
	if (combined.size > MAX_CART_LINES) throw new TypeError(`A cart may contain no more than ${MAX_CART_LINES} products.`);
	const normalized = Array.from(combined, ([productId, item]) => ({ productId, quantity: item.quantity, ...(item.purchaseType === 'preorder' ? { purchaseType: 'preorder' } : {}) }));
	const totalQuantity = normalized.reduce((total, item) => total + item.quantity, 0);
	if (!Number.isSafeInteger(totalQuantity)) throw new TypeError('Total cart quantity is too large.');
	return normalized;
}

export function readCartItems(storage, key) {
	const stored = storage.getItem(key);
	if (stored === null) return [];
	return normalizeCartItems(JSON.parse(stored));
}

export function writeCartItems(storage, key, items) {
	const normalized = normalizeCartItems(items);
	storage.setItem(key, JSON.stringify(normalized));
	return normalized;
}

export function mergeCartItems(accountItems, guestItems) {
	return normalizeCartItems([...normalizeCartItems(accountItems), ...normalizeCartItems(guestItems)]);
}

export function setCartItemQuantity(items, productId, quantity, purchaseType) {
	if (!isPositiveSafeInteger(productId) || !isPositiveSafeInteger(quantity)) {
		throw new TypeError('Product ID and quantity must be positive safe integers.');
	}
	const existing = normalizeCartItems(items).find((item) => item.productId === productId);
	return normalizeCartItems([
		...normalizeCartItems(items).filter((item) => item.productId !== productId),
		{ productId, quantity, purchaseType: purchaseType || existing?.purchaseType || 'release_day' },
	]);
}

export function removeCartItem(items, productId) {
	if (!isPositiveSafeInteger(productId)) throw new TypeError('Product ID must be a positive safe integer.');
	return normalizeCartItems(items).filter((item) => item.productId !== productId);
}

export function cartItemCount(items) {
	const count = normalizeCartItems(items).reduce((total, item) => total + item.quantity, 0);
	if (!Number.isSafeInteger(count)) throw new TypeError('Total cart quantity is too large.');
	return count;
}
