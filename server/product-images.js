import { randomBytes } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { chmod, copyFile, mkdir, open, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DECODED_PIXELS = 20_000_000;
const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowedFormats = {
	'image/jpeg': { format: 'jpeg' },
	'image/png': { format: 'png' },
	'image/webp': { format: 'webp' },
};

function imageError(status, message) {
	return Object.assign(new Error(message), { status });
}

function isWithin(parent, child) {
	const relative = path.relative(parent, child);
	return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function resolveProductImageDirectory(configuredPath) {
	if (typeof configuredPath !== 'string' || !configuredPath.trim() || !path.isAbsolute(configuredPath)) return null;
	const resolved = path.resolve(configuredPath);
	if (isWithin(projectDirectory, resolved)) return null;
	return resolved;
}

export async function ensureProductImageDirectory(configuredPath) {
	const resolved = resolveProductImageDirectory(configuredPath);
	if (!resolved) return null;
	try {
		await mkdir(resolved, { recursive: true, mode: 0o700 });
		const actualPath = await realpath(resolved);
		if (isWithin(projectDirectory, actualPath)) return null;
		if (process.platform !== 'win32') await chmod(actualPath, 0o700);
		return actualPath;
	} catch {
		return null;
	}
}

function sniffFormat(buffer) {
	if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return allowedFormats['image/jpeg'];
	if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return allowedFormats['image/png'];
	if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return allowedFormats['image/webp'];
	return null;
}

async function removeTemporaryFiles(files) {
	await Promise.all(files.map(async (file) => {
		try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
	}));
}

export async function stageProductImage(request, directory, declaredType) {
	const expected = allowedFormats[declaredType];
	if (!expected) throw imageError(415, 'Choose a JPEG, PNG, or WebP image.');
	const contentLength = request.get('Content-Length');
	if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_PRODUCT_IMAGE_BYTES)) {
		request.resume();
		throw imageError(413, 'Image must be no larger than 5 MiB.');
	}

	const rawPath = path.join(directory, `.incoming-${randomBytes(24).toString('hex')}`);
	const normalizedPath = path.join(directory, `.normalized-${randomBytes(24).toString('hex')}`);
	let byteCount = 0;
	const byteLimit = new Transform({
		transform(chunk, encoding, callback) {
			byteCount += chunk.length;
			if (byteCount > MAX_PRODUCT_IMAGE_BYTES) return callback(imageError(413, 'Image must be no larger than 5 MiB.'));
			callback(null, chunk);
		},
	});
	try {
		await pipeline(request, byteLimit, createWriteStream(rawPath, { flags: 'wx', mode: 0o600 }));
		if (byteCount === 0) throw imageError(422, 'Choose a non-empty image file.');
		const header = Buffer.alloc(16);
		const file = await open(rawPath, 'r');
		try { await file.read(header, 0, header.length, 0); } finally { await file.close(); }
		const detected = sniffFormat(header);
		if (!detected || detected.format !== expected.format) throw imageError(422, 'Image content does not match its JPEG, PNG, or WebP type.');

		let metadata;
		try {
			metadata = await sharp(rawPath, { limitInputPixels: MAX_DECODED_PIXELS, animated: true, pages: 2, failOn: 'error' }).metadata();
		} catch {
			throw imageError(422, 'Image file could not be decoded.');
		}
		if (metadata.format !== detected.format || !metadata.width || !metadata.height
			|| metadata.width * metadata.height > MAX_DECODED_PIXELS || (metadata.pages ?? 1) > 1) {
			throw imageError(422, 'Use a static JPEG, PNG, or WebP image no larger than 20 megapixels.');
		}

		try {
			const normalized = sharp(rawPath, { limitInputPixels: MAX_DECODED_PIXELS, failOn: 'error' }).rotate();
			if (detected.format === 'jpeg') normalized.jpeg({ quality: 88 });
			else if (detected.format === 'png') normalized.png({ compressionLevel: 9 });
			else normalized.webp({ quality: 88 });
			// Sharp strips metadata unless a metadata-preserving option is requested.
			await normalized.toFile(normalizedPath);
			if (process.platform !== 'win32') await chmod(normalizedPath, 0o600);
		} catch {
			throw imageError(422, 'Image file could not be safely processed.');
		}

		const normalizedStat = await stat(normalizedPath);
		if (normalizedStat.size < 1 || normalizedStat.size > MAX_PRODUCT_IMAGE_BYTES) {
			throw imageError(422, 'Processed image must be no larger than 5 MiB.');
		}

		let key;
		let storedPath;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			key = randomBytes(32).toString('hex');
			storedPath = path.join(directory, key);
			try {
				await copyFile(normalizedPath, storedPath, constants.COPYFILE_EXCL);
				if (process.platform !== 'win32') await chmod(storedPath, 0o600);
				break;
			} catch (error) {
				if (error.code === 'EEXIST') {
					if (attempt < 2) continue;
					throw error;
				}
				try { await unlink(storedPath); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
				throw error;
			}
		}
		return { key, mimeType: declaredType, sizeBytes: normalizedStat.size, storedPath };
	} finally {
		await removeTemporaryFiles([rawPath, normalizedPath]);
	}
}

export async function removeProductImageFile(directory, key) {
	if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return;
	const storedPath = path.join(directory, key);
	try { await unlink(storedPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

