import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { formatPrice, postJson } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';

export default function Checkout() {
	const { user, authReady, cartItems, cartReady, cartError } = useOutletContext();
	const [checkout, setCheckout] = useState(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const [retryCount, setRetryCount] = useState(0);
	const itemsKey = JSON.stringify(cartItems);

	useEffect(() => {
		if (!authReady || !user || !cartReady || cartItems.length === 0) {
			setCheckout(null);
			setLoading(false);
			return undefined;
		}
		const controller = new AbortController();
		setCheckout(null);
		setLoading(true);
		setError('');
		postJson('/api/checkout/quote', { items: JSON.parse(itemsKey) }, controller.signal)
			.then(setCheckout)
			.catch((cause) => { if (cause.name !== 'AbortError') setError(cause.message); })
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [authReady, user?.id, user?.role, cartReady, itemsKey, retryCount]);

	if (!authReady) return <p role="status" className="state-message">Checking account…</p>;

	return (
		<section className="checkout-page">
			<p className="eyebrow">REVIEW YOUR SELECTION</p>
			<h1 className="page-title">Checkout</h1>
			{!user && <div className="state-message">
				<h2 className="h4">Log in to continue</h2>
				<p>Checkout requires an authenticated customer account. Your guest cart will be kept and merged after login.</p>
				<Link className="btn btn-primary" to="/login" state={{ returnTo: '/checkout' }}>Log in</Link>
				<Link className="btn btn-outline-dark ml-2" to="/cart">Return to cart</Link>
			</div>}
			{user && !cartReady && <div className="state-message">
				<h2 className="h4">{cartError ? 'Saved cart unavailable' : 'Loading your cart…'}</h2>
				{cartError && <p className="mb-0">Clear the saved cart from the page banner above, then add your products again.</p>}
				{!cartError && <p className="mb-0">Your saved cart is being loaded.</p>}
			</div>}
			{user && cartReady && cartItems.length === 0 && <div className="state-message">
				<h2 className="h4">Your cart is empty</h2>
				<Link className="btn btn-primary" to="/products">Continue shopping</Link>
			</div>}
			{user && cartReady && cartItems.length > 0 && <>
				{loading && <p className="state-message" role="status">Rechecking prices and availability…</p>}
				{error && <div className="alert alert-danger" role="alert">{error} <button type="button" className="btn btn-sm btn-outline-dark ml-2" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></div>}
				{checkout && <div className="checkout-layout">
					<div>
						<section className="checkout-panel" aria-labelledby="checkout-contact-title">
							<h2 id="checkout-contact-title" className="h4">Customer contact</h2>
							<p className="mb-1">{checkout.contact.firstName} {checkout.contact.lastName}</p>
							<p className="mb-0">{checkout.contact.email}</p>
							<Link to="/account" className="small">Update account details</Link>
						</section>
						<section className="checkout-panel mt-3" aria-labelledby="pickup-title">
							<h2 id="pickup-title" className="h4">Pickup</h2>
							<p className="mb-1"><strong>In-store pickup</strong></p>
							<p className="mb-0">Pickup arrangements will be confirmed when payment processing is available.</p>
						</section>
						<section className="checkout-panel mt-3" aria-labelledby="payment-title">
							<h2 id="payment-title" className="h4">Payment</h2>
							<p className="mb-0">Payment is not available yet. No payment information is collected and no order or charge will be created.</p>
						</section>
					</div>
					<aside className="cart-summary" aria-labelledby="checkout-summary-title">
						<h2 id="checkout-summary-title" className="h4">Order summary</h2>
						{checkout.quote.items.map((item) => <div className="checkout-line" key={item.productId}>
							{item.imageUrl && <ProductImage src={item.imageUrl} className="checkout-line-image" alt="" />}
							<div className="flex-grow-1">
								<strong>{item.name || `Unavailable product #${item.productId}`}</strong>
								{item.purchaseType === 'preorder' && <p className="small mb-0">Preorder</p>}
								<p className="small mb-0">Quantity: {item.quantity}</p>
								{!item.available && <p className="text-danger small mb-0">{item.issue}</p>}
							</div>
							<strong>{item.lineTotalCents === null ? '—' : formatPrice(item.lineTotalCents)}</strong>
						</div>)}
						<hr />
						<p className="d-flex justify-content-between"><span>{checkout.quote.canCheckout ? 'Subtotal' : 'Subtotal for available items'}</span><strong>{formatPrice(checkout.quote.subtotalCents)}</strong></p>
						<p className="d-flex justify-content-between"><span>Tax</span><span>Not configured</span></p>
						<p className="d-flex justify-content-between checkout-final-total"><strong>Final total</strong><strong>Pending tax rules</strong></p>
						{!checkout.quote.canCheckout && <div className="alert alert-warning">Some cart items are no longer available in the requested quantities. Unavailable lines are not included in the subtotal. Return to your cart to reduce or remove them.</div>}
						<p className="small text-muted">This is a current quote only. Prices and availability are checked again before any future order is accepted.</p>
						<Link className="btn btn-outline-dark btn-block" to="/cart">Return to Cart</Link>
						{checkout.quote.canCheckout && <Link className="btn btn-link btn-block" to="/products">Continue Shopping</Link>}
					</aside>
				</div>}
				{!loading && !error && !checkout && <p role="status" className="state-message">Preparing your checkout quote…</p>}
			</>}
		</section>
	);
}
