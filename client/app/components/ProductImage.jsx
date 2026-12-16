import { useState } from 'react';
import { API_URL } from '../api.js';

export default function ProductImage({ src, alt = '', className = 'product-image', loading }) {
	const [failedSrc, setFailedSrc] = useState('');
	if (!src || failedSrc === src) return <div className={`${className} image-placeholder`} aria-hidden="true">✧</div>;
	const storedImage = src.startsWith('/api/product-images/');
	const resolvedSrc = storedImage ? `${API_URL.replace(/\/$/, '')}${src}` : src;
	return <img className={className} src={resolvedSrc} alt={alt} loading={loading}
		crossOrigin={storedImage ? 'use-credentials' : undefined} onError={() => setFailedSrc(src)} />;
}
