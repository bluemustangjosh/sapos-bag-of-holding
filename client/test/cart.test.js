import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	cartItemCount,
	cartStorageKey,
	GUEST_CART_STORAGE_KEY,
	mergeCartItems,
	readCartItems,
	setCartItemQuantity,
	writeCartItems,
} from '../app/cart.js';

class MemoryStorage {
	values = new Map();

	getItem(key) {
		return this.values.get(key) ?? null;
	}

	setItem(key, value) {
		this.values.set(key, value);
	}

	removeItem(key) {
		this.values.delete(key);
	}
}

test('persists cart IDs and quantities without storing prices', () => {
	const storage = new MemoryStorage();
	const items = [{ productId: 7, quantity: 2 }];

	writeCartItems(storage, GUEST_CART_STORAGE_KEY, items);
	assert.deepEqual(readCartItems(storage, GUEST_CART_STORAGE_KEY), items);
	assert.equal(storage.getItem(GUEST_CART_STORAGE_KEY), '[{"productId":7,"quantity":2}]');
	assert.equal(cartItemCount(items), 2);
});

test('keeps customer carts isolated and merges guest items only into the selected account', () => {
	const storage = new MemoryStorage();
	const customerA = cartStorageKey(11);
	const customerB = cartStorageKey(12);
	writeCartItems(storage, customerA, [{ productId: 1, quantity: 2 }]);
	writeCartItems(storage, customerB, [{ productId: 2, quantity: 1 }]);
	writeCartItems(storage, GUEST_CART_STORAGE_KEY, [{ productId: 1, quantity: 1 }, { productId: 3, quantity: 4 }]);

	const merged = mergeCartItems(readCartItems(storage, customerA), readCartItems(storage, GUEST_CART_STORAGE_KEY));
	writeCartItems(storage, customerA, merged);
	storage.removeItem(GUEST_CART_STORAGE_KEY);

	assert.deepEqual(readCartItems(storage, customerA), [
		{ productId: 1, quantity: 3 },
		{ productId: 3, quantity: 4 },
	]);
	assert.deepEqual(readCartItems(storage, customerB), [{ productId: 2, quantity: 1 }]);
	assert.deepEqual(readCartItems(storage, GUEST_CART_STORAGE_KEY), []);
});

test('retains preorder type through quantity changes and guest/account cart merging', () => {
	const preorder = [{ productId: 8, quantity: 1, purchaseType: 'preorder' }];
	assert.deepEqual(setCartItemQuantity(preorder, 8, 3), [{ productId: 8, quantity: 3, purchaseType: 'preorder' }]);
	assert.deepEqual(mergeCartItems(preorder, [{ productId: 8, quantity: 2, purchaseType: 'preorder' }]), [
		{ productId: 8, quantity: 3, purchaseType: 'preorder' },
	]);
	assert.throws(() => mergeCartItems(preorder, [{ productId: 8, quantity: 1 }]), /both a preorder and a release-day purchase/);
});

test('rejects invalid quantities and unsafe cart data', () => {
	assert.throws(() => writeCartItems(new MemoryStorage(), GUEST_CART_STORAGE_KEY, [{ productId: 1, quantity: -1 }]), /invalid product or quantity/);
	assert.throws(() => mergeCartItems([], [{ productId: 1, quantity: Number.MAX_SAFE_INTEGER }, { productId: 1, quantity: 1 }]), /too large/);
	assert.throws(() => cartItemCount([{ productId: 1, quantity: Number.MAX_SAFE_INTEGER }, { productId: 2, quantity: 1 }]), /too large/);
	assert.throws(() => cartStorageKey(0), /positive safe integer/);
});
