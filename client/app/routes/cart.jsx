import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { formatPrice, postJson } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';

export default function Cart() {
	const {
		cartItems, cartReady, cartError, cartBusy, user,
		updateCartQuantity, removeFromCart, clearCart,
	} = useOutletContext();
	const [quote, setQuote] = useState(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const [actionError, setActionError] = useState('');
	const [retryCount, setRetryCount] = useState(0);
	const itemsKey = JSON.stringify(cartItems);

	useEffect(() => {
		if (!cartReady) {
			setLoading(false);
			setQuote(null);
			return undefined;
		}
		if (cartItems.length === 0) {
			setQuote(null);
			setError('');
			setLoading(false);
			return undefined;
		}
		const controller = new AbortController();
		setQuote(null);
		setLoading(true);
		setError('');
		postJson('/api/cart/quote', { items: JSON.parse(itemsKey) }, controller.signal)
			.then((result) => setQuote(result.quote))
			.catch((cause) => { if (cause.name !== 'AbortError') setError(cause.message); })
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [cartReady, itemsKey, retryCount, user?.role]);

	async function changeQuantity(productId, quantity) {
		setActionError('');
		try {
			await updateCartQuantity(productId, quantity);
		} catch (cause) {
			setActionError(cause.message);
		}
	}

	function remove(productId) {
		setActionError('');
		try {
			removeFromCart(productId);
		} catch (cause) {
			setActionError(cause.message);
		}
	}

	return (
		<section className="cart-page">
			<p className="eyebrow">YOUR BAG</p>
			<h1 className="page-title">Shopping cart</h1>
			{!cartReady && <div className="state-message">
				<h2 className="h4">{cartError ? 'Saved cart unavailable' : 'Loading your cart…'}</h2>
				{cartError && <button type="button" className="btn btn-outline-dark" onClick={clearCart}>Clear saved cart</button>}
				{!cartError && <p className="mb-0">Your saved cart is being loaded.</p>}
			</div>}
			{cartReady && cartItems.length === 0 && <div className="state-message">
				<h2 className="h4">Your cart is empty</h2>
				<p>Add an available product to keep it here while you browse.</p>
				<Link className="btn btn-primary" to="/products">Browse products</Link>
			</div>}
			{cartReady && cartItems.length > 0 && <>
				{cartBusy && <p role="status" className="text-muted">Updating your cart…</p>}
				{loading && <p className="state-message" role="status">Checking current prices and availability…</p>}
				{error && <div className="alert alert-danger" role="alert">{error} <button type="button" className="btn btn-sm btn-outline-dark ml-2" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></div>}
				{actionError && <div className="alert alert-danger" role="alert">{actionError}</div>}
				{quote && <div className="cart-layout">
					<div className="cart-lines">
						{quote.items.map((item) => {
							const label = item.name || `Unavailable product #${item.productId}`;
							return <article className="cart-line" key={item.productId}>
								<ProductImage src={item.imageUrl} className="cart-line-image" alt={item.name || ''} />
								<div className="cart-line-details">
									<h2 className="h5">{label}</h2>
									{item.purchaseType === 'preorder' && <p className="small mb-1">Preorder</p>}
									{item.priceCents !== null && <p className="mb-1">Unit price: <strong>{formatPrice(item.priceCents)}</strong></p>}
									<p className={item.available ? 'availability available' : 'availability unavailable'}>
										{item.available ? 'Available' : (item.issue || 'Unavailable')}
									</p>
									<div className="cart-quantity-controls" role="group" aria-label={`Quantity controls for ${label}`}>
										<button type="button" className="btn btn-outline-dark" aria-label={`Decrease ${label} quantity`} disabled={cartBusy || item.quantity <= 1} onClick={() => void changeQuantity(item.productId, item.quantity - 1)}>−</button>
										<span aria-live="polite" aria-label={`Quantity ${item.quantity}`}>{item.quantity}</span>
										<button type="button" className="btn btn-outline-dark" aria-label={`Increase ${label} quantity`} disabled={cartBusy || !item.available} onClick={() => void changeQuantity(item.productId, item.quantity + 1)}>+</button>
										<button type="button" className="btn btn-link" disabled={cartBusy} onClick={() => remove(item.productId)}>Remove</button>
									</div>
								</div>
								<div className="cart-line-total">
									<strong>{item.lineTotalCents === null ? 'Not included' : formatPrice(item.lineTotalCents)}</strong>
								</div>
							</article>;
						})}
					</div>
					<aside className="cart-summary" aria-labelledby="cart-summary-title">
						<h2 id="cart-summary-title" className="h4">Order summary</h2>
						<p className="d-flex justify-content-between"><span>{quote.canCheckout ? 'Subtotal' : 'Subtotal for available items'}</span><strong>{formatPrice(quote.subtotalCents)}</strong></p>
						{!quote.canCheckout && <p className="text-muted">Resolve unavailable quantities before continuing. Unavailable lines are not included in this subtotal.</p>}
						<Link className="btn btn-primary btn-block" to="/checkout">Proceed to Checkout</Link>
						<Link className="btn btn-outline-dark btn-block mt-2" to="/products">Continue Shopping</Link>
						<button type="button" className="btn btn-link btn-block" disabled={cartBusy} onClick={clearCart}>Clear cart</button>
					</aside>
				</div>}
				{!loading && !error && !quote && <p role="status" className="state-message">Preparing your current cart quote…</p>}
			</>}
		</section>
	);
}
