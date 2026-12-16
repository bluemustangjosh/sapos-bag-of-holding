function invalid(message) {
	return { value: null, error: message };
}

export function parseDollarPrice(value, label, { optional = false } = {}) {
	const input = typeof value === 'string' ? value.trim() : '';
	if (!input && optional) return { value: null, error: null };
	if (!/^\d+(?:\.\d{1,2})?$/.test(input)) {
		return invalid(`${label} must be a nonnegative dollar amount with no more than two decimal places.`);
	}

	const [dollars, fraction = ''] = input.split('.');
	if (input.length > 18) return invalid(`${label} is outside the supported price range.`);
	const cents = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, '0'));
	if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return invalid(`${label} is outside the supported price range.`);
	return { value: Number(cents), error: null };
}

export function parseNonnegativeWholeNumber(value, label) {
	const input = typeof value === 'string' ? value.trim() : '';
	if (!/^\d+$/.test(input)) return invalid(`${label} must be a nonnegative whole number.`);
	const number = Number(input);
	if (!Number.isSafeInteger(number)) return invalid(`${label} is outside the supported range.`);
	return { value: number, error: null };
}

export function parsePositiveWholeNumber(value, label) {
	const result = parseNonnegativeWholeNumber(value, label);
	if (result.error) return result;
	if (result.value === 0) return invalid(`${label} must be a positive whole number.`);
	return result;
}
