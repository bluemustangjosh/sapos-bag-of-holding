import { useId, useState } from 'react';
import { useOutletContext } from 'react-router';

export default function AddToCartControl({ product, compact = false }) {
	const { addToCart, cartReady, cartBusy, user } = useOutletContext();
	const quantityId = useId();
	const [quantity, setQuantity] = useState('1');
	const [message, setMessage] = useState('');
	const [error, setError] = useState('');
	const [sending, setSending] = useState(false);
	const storeToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
	const upcomingRelease = product.releaseDate && product.releaseDate > storeToday;
	const preorderEligible = product.preordersEnabled && upcomingRelease;
	const preorderAvailable = preorderEligible && (!product.preordersPlayersOnly || user?.role === 'player');
	const eligible = upcomingRelease ? preorderAvailable : product.available;

	async function submit(event) {
		event.preventDefault();
		setSending(true);
		setMessage('');
		setError('');
		try {
			await addToCart(product.id, Number(quantity), preorderAvailable ? 'preorder' : 'release_day');
			setMessage(`${product.name} added to your cart.`);
		} catch (cause) {
			setError(cause.message);
		} finally {
			setSending(false);
		}
	}

	return (
		<form className={`add-to-cart-form${compact ? ' is-compact' : ''}`} onSubmit={submit}>
			<div className="form-group mb-2">
				<label htmlFor={quantityId}>Quantity</label>
				<input
					id={quantityId}
					className="form-control"
					type="number"
					min="1"
					step="1"
					inputMode="numeric"
					value={quantity}
					onChange={(event) => setQuantity(event.target.value)}
					disabled={!eligible || !cartReady || cartBusy || sending}
				/>
			</div>
			{product.releaseDate && <p className="small">Release date: <time dateTime={product.releaseDate}>{product.releaseDate}</time></p>}
			{(product.regularLimitEnabled || product.playerLimitEnabled) && <p className="small">{(user?.role === 'player' ? product.playerLimitEnabled : product.regularLimitEnabled)
				? `Limit: ${user?.role === 'player' ? product.playerLimitUnits : product.regularLimitUnits} unit(s) per ${product.purchaseLimitPeriod}. Your allowance is checked at checkout.`
				: 'No purchase limit applies to your customer group.'}</p>}
			{upcomingRelease && !preorderAvailable && <p className="small">{product.preordersPlayersOnly
				? 'Preorders are limited to Players. Log in with an eligible Player account to preorder.'
				: 'This product is not available to purchase before its release date.'}</p>}
			<button className={`btn ${preorderAvailable ? 'btn-warning' : 'btn-primary'}`} type="submit" disabled={!eligible || !cartReady || cartBusy || sending}>
				{sending ? 'Adding…' : preorderAvailable ? 'Preorder' : 'Add to Cart'}
			</button>
			{message && <p className="cart-action-message" role="status">{message}</p>}
			{error && <p className="cart-action-error" role="alert">{error}</p>}
		</form>
	);
}
