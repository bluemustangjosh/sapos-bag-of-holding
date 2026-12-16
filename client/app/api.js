export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
let csrfToken = '';

export function setCsrfToken(token) {
	csrfToken = typeof token === 'string' ? token : '';
}

export async function refreshCsrfToken(signal) {
	const result = await requestJson('/api/auth/csrf', { signal });
	setCsrfToken(result.csrfToken);
	return result.csrfToken;
}

async function requestJson(path, { method = 'GET', payload, body, contentType, signal } = {}) {
	const headers = {};
	if (payload !== undefined) headers['Content-Type'] = 'application/json';
	else if (contentType) headers['Content-Type'] = contentType;
	if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
		if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
	}
	const response = await fetch(`${API_URL}${path}`, {
		method,
		credentials: 'include',
		signal,
		headers,
		body: payload === undefined ? body : JSON.stringify(payload),
	});
	let data;
	try {
		data = await response.json();
	} catch {
		throw new Error('The server returned an unreadable response.');
	}
	if (!response.ok) {
		const error = new Error(Array.isArray(data.errors) ? data.errors.join(' ') : 'The request could not be completed.');
		error.status = response.status;
		throw error;
	}
	if (data.csrfToken) setCsrfToken(data.csrfToken);
	return data;
}

export function getJson(path, signal) {
	return requestJson(path, { signal });
}

export function postJson(path, body, signal) {
	return requestJson(path, { method: 'POST', payload: body, signal });
}

export function patchJson(path, body) {
	return requestJson(path, { method: 'PATCH', payload: body });
}

export function deleteJson(path) {
	return requestJson(path, { method: 'DELETE' });
}

export function uploadFile(path, file) {
	return requestJson(path, { method: 'POST', body: file, contentType: file.type });
}

export function putJson(path, body) {
	return requestJson(path, { method: 'PUT', payload: body });
}

export function formatPrice(priceCents) {
	return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(priceCents / 100);
}
