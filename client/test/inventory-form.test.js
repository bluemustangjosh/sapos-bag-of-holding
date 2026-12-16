import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDollarPrice, parseNonnegativeWholeNumber, parsePositiveWholeNumber } from '../app/inventory-form.js';

test('parses dollar strings into exact integer cents', () => {
	for (const [input, expected] of [['19.99', 1999], ['19.95', 1995], ['20', 2000], ['20.50', 2050], ['0.01', 1]]) {
		assert.deepEqual(parseDollarPrice(input, 'Regular price'), { value: expected, error: null });
	}
});

test('allows an optional price to remain unset', () => {
	assert.deepEqual(parseDollarPrice('', 'Player price', { optional: true }), { value: null, error: null });
	assert.deepEqual(parseDollarPrice('  ', 'Player price', { optional: true }), { value: null, error: null });
});

test('rejects invalid, negative, over-precision, and unsafe price values', () => {
	for (const input of ['-1', '1.001', 'one', '1,000.00', 'Infinity', '90071992547409.92']) {
		assert.match(parseDollarPrice(input, 'Player price').error, /Player price/);
	}
	assert.match(parseDollarPrice('', 'Regular price').error, /Regular price/);
});

test('accepts only nonnegative whole-number thresholds', () => {
	assert.deepEqual(parseNonnegativeWholeNumber('0', 'Low-stock threshold'), { value: 0, error: null });
	assert.deepEqual(parseNonnegativeWholeNumber('5', 'Low-stock threshold'), { value: 5, error: null });
	for (const input of ['', '-1', '1.5', 'one', '9007199254740992']) {
		assert.match(parseNonnegativeWholeNumber(input, 'Low-stock threshold').error, /Low-stock threshold/);
	}
});

test('accepts positive whole-number purchase limits only', () => {
	assert.deepEqual(parsePositiveWholeNumber('1', 'Regular customer limit'), { value: 1, error: null });
	assert.deepEqual(parsePositiveWholeNumber('25', 'Player customer limit'), { value: 25, error: null });
	for (const input of ['', '0', '-1', '1.5', 'one', '9007199254740992']) {
		assert.match(parsePositiveWholeNumber(input, 'Regular customer limit').error, /Regular customer limit/);
	}
});
