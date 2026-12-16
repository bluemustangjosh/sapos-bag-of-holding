import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatPrice, getJson } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';
import AddToCartControl from '../components/AddToCartControl.jsx';

export default function ProductDetail() {
	const { id } = useParams();
	const [product, setProduct] = useState(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');
	const [notFound, setNotFound] = useState(false);

	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		setError('');
		setNotFound(false);
		getJson(`/api/products/${encodeURIComponent(id)}`, controller.signal)
			.then((data) => setProduct(data.product))
			.catch((cause) => {
				if (cause.name === 'AbortError') return;
				if (cause.status === 404) setNotFound(true);
				else setError(cause.message);
			})
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [id]);

	if (loading) return <p role="status" className="state-message">Loading product…</p>;
	if (error) return <div role="alert" className="alert alert-danger">{error}</div>;
	if (notFound || !product) return <section className="state-message"><h1 className="h3">Product not found</h1><p>This product may no longer be in the catalog.</p><Link to="/products">Back to catalog</Link></section>;

	return (
		<section>
			<p><Link to="/products">← Back to catalog</Link></p>
			<div className="row product-detail">
				<div className="col-md-6 mb-4"><ProductImage src={product.imageUrl} className="detail-image" alt={product.name} /></div>
				<div className="col-md-6 py-md-3">
					<span className="category-label">{product.category}</span>
					<h1 className="page-title mt-2">{product.name}</h1>
					<p className="detail-price">{formatPrice(product.priceCents)}</p>
					<p className={product.available ? 'availability available' : 'availability unavailable'}>{product.available ? 'In stock' : 'Unavailable'}</p>
					<h2 className="h5 mt-4">About this product</h2>
					<p className="detail-description">{product.description}</p>
					<AddToCartControl product={product} />
				</div>
			</div>
		</section>
	);
}
