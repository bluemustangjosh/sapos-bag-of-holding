import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatPrice, getJson } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';
import AddToCartControl from '../components/AddToCartControl.jsx';

export default function Products() {
	const [searchParams, setSearchParams] = useSearchParams();
	const search = searchParams.get('search') || '';
	const categoryId = searchParams.get('categoryId') || '';
	const [categories, setCategories] = useState([]);
	const [products, setProducts] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');

	useEffect(() => {
		const controller = new AbortController();
		getJson('/api/categories', controller.signal)
			.then((data) => setCategories(data.categories))
			.catch((cause) => { if (cause.name !== 'AbortError') setError(cause.message); });
		return () => controller.abort();
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		setError('');
		const query = new URLSearchParams();
		if (search.trim()) query.set('search', search.trim());
		if (categoryId) query.set('categoryId', categoryId);
		getJson(`/api/products${query.size ? `?${query}` : ''}`, controller.signal)
			.then((data) => setProducts(data.products))
			.catch((cause) => { if (cause.name !== 'AbortError') setError(cause.message); })
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [search, categoryId]);

	function updateFilter(key, value) {
		const next = new URLSearchParams(searchParams);
		if (value) next.set(key, value);
		else next.delete(key);
		setSearchParams(next);
	}

	return (
		<section>
			<p className="eyebrow">THE COLLECTION</p>
			<div className="d-flex flex-wrap justify-content-between align-items-end mb-4">
				<div><h1 className="page-title mb-1">Product catalog</h1><p className="text-muted mb-0">Find something worth adding to your collection.</p></div>
			</div>
			<div className="filter-panel form-row mb-4">
				<div className="form-group col-md-7 mb-2">
					<label htmlFor="product-search">Search by name</label>
					<input id="product-search" className="form-control" type="search" value={search} onChange={(event) => updateFilter('search', event.target.value)} placeholder="Try a card or set name" />
				</div>
				<div className="form-group col-md-5 mb-2">
					<label htmlFor="category-filter">Category</label>
					<select id="category-filter" className="form-control" value={categoryId} onChange={(event) => updateFilter('categoryId', event.target.value)}>
						<option value="">All categories</option>
						{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
					</select>
				</div>
			</div>
			{loading && <p role="status" className="state-message">Loading products…</p>}
			{error && <div role="alert" className="alert alert-danger">{error}</div>}
			{!loading && !error && products.length === 0 && <div className="state-message"><h2 className="h4">No products found</h2><p className="mb-0">Try another search or category.</p></div>}
			{!loading && !error && products.length > 0 && <div className="row">
				{products.map((product) => <div className="col-sm-6 col-lg-4 mb-4" key={product.id}>
					<article className="product-card h-100 d-flex flex-column">
						<Link to={`/products/${product.id}`} className="product-card-link">
							<ProductImage src={product.imageUrl} className="product-image" loading="lazy" />
							<div className="product-card-body">
								<span className="category-label">{product.category}</span>
								<h2 className="h5 mt-2 mb-2">{product.name}</h2>
								<p className="text-muted product-description">{product.description}</p>
								<div className="d-flex justify-content-between align-items-center"><strong className="product-price">{formatPrice(product.priceCents)}</strong><span className={product.available ? 'availability available' : 'availability unavailable'}>{product.available ? 'In stock' : 'Unavailable'}</span></div>
							</div>
						</Link>
						<div className="product-card-actions"><AddToCartControl product={product} compact /></div>
					</article>
				</div>)}
			</div>}
		</section>
	);
}
