import { Link, Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useNavigate } from 'react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, postJson, refreshCsrfToken } from './api.js';
import {
	cartItemCount,
	cartStorageKey,
	GUEST_CART_STORAGE_KEY,
	mergeCartItems,
	readCartItems,
	removeCartItem,
	setCartItemQuantity,
	writeCartItems,
} from './cart.js';

export function Layout({ children }) {
	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="theme-color" content="#201E22" />
				<title>SAPOS Bag Of Holding</title>
				<link rel="icon" href="data:," />
				<link rel="stylesheet" href="https://maxcdn.bootstrapcdn.com/bootstrap/4.1.3/css/bootstrap.min.css" />
				<link rel="stylesheet" href="/main.css" />
				<Meta />
				<Links />
			</head>
			<body>
				{children}
				<ScrollRestoration />
				<Scripts />
			</body>
		</html>
	);
}

export default function App() {
	const [user, setUser] = useState(null);
	const [permissions, setPermissions] = useState([]);
	const [authReady, setAuthReady] = useState(false);
	const [authError, setAuthError] = useState('');
	const [loggingOut, setLoggingOut] = useState(false);
	const [categories, setCategories] = useState([]);
	const [categoriesLoading, setCategoriesLoading] = useState(true);
	const [categoryError, setCategoryError] = useState('');
	const [menuOpen, setMenuOpen] = useState(false);
	const [cartData, setCartData] = useState({ scope: null, items: [], error: '' });
	const [cartBusy, setCartBusy] = useState(false);
	const cartBusyRef = useRef(false);
	const location = useLocation();
	const navigate = useNavigate();
	const cartScope = user ? `customer:${user.id}` : 'guest';
	const cartReady = authReady && cartData.scope === cartScope && !cartData.error;
	const cartItems = cartReady ? cartData.items : [];
	const cartError = cartData.scope === cartScope ? cartData.error : '';
	const cartCount = cartReady ? cartItemCount(cartItems) : 0;

	const refreshPermissions = useCallback(async (signal) => {
		const access = await getJson('/api/account/permissions', signal);
		setPermissions((current) => (
			current.length === access.permissions.length
				&& current.every((permission, index) => permission === access.permissions[index])
				? current
				: access.permissions
		));
		return access.permissions;
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		async function loadAccount() {
			try {
				await refreshCsrfToken(controller.signal);
				const result = await getJson('/api/auth/me', controller.signal);
				setUser(result.user);
				if (result.user) {
					await refreshPermissions(controller.signal);
				} else setPermissions([]);
			} catch (error) {
				if (error.name !== 'AbortError') {
					setPermissions([]);
					setAuthError(error.message);
				}
			} finally {
				if (!controller.signal.aborted) setAuthReady(true);
			}
		}
		loadAccount();
		return () => controller.abort();
	}, [refreshPermissions]);

	useEffect(() => {
		const controller = new AbortController();
		getJson('/api/categories', controller.signal)
			.then((data) => setCategories(data.categories))
			.catch((error) => { if (error.name !== 'AbortError') { setCategories([]); setCategoryError(error.message); } })
			.finally(() => { if (!controller.signal.aborted) setCategoriesLoading(false); });
		return () => controller.abort();
	}, []);

	useEffect(() => {
		if (!authReady) return;
		const scope = user ? `customer:${user.id}` : 'guest';
		const storageKey = cartStorageKey(user?.id ?? null);
		try {
			const storage = window.localStorage;
			let items = readCartItems(storage, storageKey);
			if (user) {
				const guestItems = readCartItems(storage, GUEST_CART_STORAGE_KEY);
				items = mergeCartItems(items, guestItems);
				writeCartItems(storage, storageKey, items);
				storage.removeItem(GUEST_CART_STORAGE_KEY);
			}
			setCartData({ scope, items, error: '' });
		} catch {
			setCartData({
				scope,
				items: [],
				error: 'Saved cart data could not be loaded or merged. Clear it to start a new cart.',
			});
		}
	}, [authReady, user?.id]);

	useEffect(() => {
		setMenuOpen(false);
	}, [location.pathname, location.search]);

	useEffect(() => {
		if (!menuOpen) return undefined;
		const closeOnEscape = (event) => {
			if (event.key === 'Escape') {
				setMenuOpen(false);
				document.getElementById('site-menu-toggle')?.focus();
			}
		};
		document.addEventListener('keydown', closeOnEscape);
		return () => document.removeEventListener('keydown', closeOnEscape);
	}, [menuOpen]);

	useEffect(() => {
		if (!authReady || !user) return undefined;
		let active = true;
		let syncing = false;
		const syncPermissions = async () => {
			if (syncing) return;
			syncing = true;
			try {
				await refreshPermissions();
				if (active) setAuthError('');
			} catch (error) {
				if (!active || error.name === 'AbortError') return;
				setPermissions([]);
				if (error.status === 401) setUser(null);
				setAuthError(error.message);
			} finally {
				syncing = false;
			}
		};
		const refreshWhenVisible = () => {
			if (!document.hidden) void syncPermissions();
		};
		const interval = window.setInterval(() => void syncPermissions(), 15000);
		window.addEventListener('focus', refreshWhenVisible);
		document.addEventListener('visibilitychange', refreshWhenVisible);
		return () => {
			active = false;
			window.clearInterval(interval);
			window.removeEventListener('focus', refreshWhenVisible);
			document.removeEventListener('visibilitychange', refreshWhenVisible);
		};
	}, [authReady, user?.id, refreshPermissions]);

	async function logout() {
		setLoggingOut(true);
		setAuthError('');
		try {
			await postJson('/api/auth/logout', {});
			setUser(null);
			setPermissions([]);
			await refreshCsrfToken();
			navigate('/login');
		} catch (error) {
			setAuthError(error.message);
		} finally {
			setLoggingOut(false);
		}
	}

	function persistCart(items) {
		if (!cartReady) throw new Error('Your saved cart is not ready yet.');
		try {
			const savedItems = writeCartItems(window.localStorage, cartStorageKey(user?.id ?? null), items);
			setCartData({ scope: cartScope, items: savedItems, error: '' });
		} catch {
			setCartData((current) => ({
				...current,
				error: 'Your cart could not be saved in this browser. Try again or clear the saved cart.',
			}));
			throw new Error('Your cart could not be saved in this browser.');
		}
	}

	async function validateCartChange(items, productId) {
		const result = await postJson('/api/cart/quote', { items });
		const line = result.quote.items.find((item) => item.productId === productId);
		if (!line?.available) throw new Error(line?.issue || 'This quantity is not currently available.');
	}

	async function addToCart(productId, quantity, purchaseType = 'release_day') {
		if (!cartReady) throw new Error('Your saved cart is not ready yet.');
		if (!Number.isSafeInteger(productId) || productId < 1 || !Number.isSafeInteger(quantity) || quantity < 1) {
			throw new Error('Choose a positive whole-number quantity.');
		}
		if (cartBusyRef.current) throw new Error('Another cart update is still in progress.');
		cartBusyRef.current = true;
		setCartBusy(true);
		try {
			const existing = cartItems.find((item) => item.productId === productId);
			if (existing && (existing.purchaseType || 'release_day') !== purchaseType) {
				throw new Error('This product is already in your cart as a different purchase type. Remove it before adding it again.');
			}
			const combinedQuantity = (existing?.quantity || 0) + quantity;
			if (!Number.isSafeInteger(combinedQuantity)) throw new Error('That cart quantity is too large.');
			const nextItems = setCartItemQuantity(cartItems, productId, combinedQuantity, purchaseType);
			await validateCartChange(nextItems, productId);
			persistCart(nextItems);
		} finally {
			cartBusyRef.current = false;
			setCartBusy(false);
		}
	}

	async function updateCartQuantity(productId, quantity) {
		if (!cartReady) throw new Error('Your saved cart is not ready yet.');
		if (!Number.isSafeInteger(productId) || productId < 1 || !Number.isSafeInteger(quantity) || quantity < 1) {
			throw new Error('Choose a positive whole-number quantity.');
		}
		if (cartBusyRef.current) throw new Error('Another cart update is still in progress.');
		const existing = cartItems.find((item) => item.productId === productId);
		if (!existing) throw new Error('That product is no longer in your cart.');
		cartBusyRef.current = true;
		setCartBusy(true);
		try {
			const nextItems = setCartItemQuantity(cartItems, productId, quantity);
			if (quantity > existing.quantity) await validateCartChange(nextItems, productId);
			persistCart(nextItems);
		} finally {
			cartBusyRef.current = false;
			setCartBusy(false);
		}
	}

	function removeFromCart(productId) {
		if (!cartReady) throw new Error('Your saved cart is not ready yet.');
		if (cartBusyRef.current) throw new Error('Another cart update is still in progress.');
		persistCart(removeCartItem(cartItems, productId));
	}

	function clearCart() {
		if (!authReady) return;
		const scope = user ? `customer:${user.id}` : 'guest';
		try {
			const storage = window.localStorage;
			storage.removeItem(cartStorageKey(user?.id ?? null));
			if (user) storage.removeItem(GUEST_CART_STORAGE_KEY);
			setCartData({ scope, items: [], error: '' });
		} catch {
			setCartData({ scope, items: [], error: 'The saved cart could not be cleared from this browser.' });
		}
	}

	const isOwner = user?.role === 'owner' || user?.role === 'super_admin';
	const homeCategories = [
		{ label: 'Pokemon', match: (name) => name.includes('pokemon') },
		{ label: 'YuGiOh', match: (name) => name.includes('yugioh') || name.includes('yu gi oh') },
		{ label: 'Magic! The Gathering', match: (name) => name.includes('magic') },
		{ label: 'One Piece', match: (name) => name.includes('one piece') },
		{ label: 'Accessories', match: (name) => name === 'accessories' },
	];
	const normalizeCategoryName = (name) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
	const categoryLinks = homeCategories.map((item) => ({ ...item, category: categories.find(({ name }) => item.match(normalizeCategoryName(name))) }));
	const roleLabels = {
		regular: 'Regular',
		player: 'Player',
		administrator: 'Administrator',
		owner: 'Store Owner',
		super_admin: 'Super Administrator',
	};

	return (
		<>
			<header className="site-header">
				<nav className="container site-nav navbar navbar-dark px-0" aria-label="Main navigation">
					<Link className="navbar-brand font-weight-bold" to="/" aria-label="SAPOS Bag Of Holding home"><img className="brand-logo" src="/images/sapo-logo.jpg" alt="" /><span className="brand-name">SAPOS <span>Bag Of Holding</span></span></Link>
					<button
						id="site-menu-toggle"
						type="button"
						className="menu-toggle"
						aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
						aria-expanded={menuOpen}
						aria-controls="site-primary-navigation"
						onClick={() => setMenuOpen((open) => !open)}
					>
						<span className="menu-toggle-lines" aria-hidden="true"><span /><span /><span /></span>
					</button>
					<div
						id="site-primary-navigation"
						className={`navbar-nav primary-nav ml-auto${menuOpen ? ' is-open' : ''}`}
						onClick={(event) => { if (event.target.closest('a')) setMenuOpen(false); }}
					>
						<Link className="nav-item nav-link" to="/">Home</Link>
						<Link className="nav-item nav-link" to="/products">Catalog</Link>
						<Link className="nav-item nav-link cart-nav-link" to="/cart" aria-label={`Shopping cart, ${cartCount} items`}>
							<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h2l2.2 10.1a2 2 0 0 0 2 1.6h8.5a2 2 0 0 0 1.9-1.4L21 8H6" /><circle cx="10" cy="20" r="1" /><circle cx="18" cy="20" r="1" /></svg>
							<span>Cart</span><span className="cart-count" aria-live="polite" aria-atomic="true">{cartCount}</span>
						</Link>
						{!authReady && <span className="nav-item nav-link" role="status">Checking account…</span>}
						{authReady && !user && <>
							<Link className="nav-item nav-link" to="/register">Register</Link>
							<Link className="nav-item nav-link" to="/login">Log in</Link>
						</>}
						{authReady && user && <>
							<Link className="nav-item nav-link" to="/account">Account</Link>
							{permissions.includes('customers.accounts.view') && <Link className="nav-item nav-link" to="/admin/accounts">Customers</Link>}
							{(permissions.includes('inventory.view') || isOwner) && <Link className="nav-item nav-link" to="/admin">Inventory</Link>}
							{isOwner && <>
								<Link className="nav-item nav-link" to="/admin/employees">Employees</Link>
								<Link className="nav-item nav-link" to="/admin/audit-logs">Audit log</Link>
							</>}
							{user.role === 'super_admin' && <Link className="nav-item nav-link" to="/admin/owners">Owners</Link>}
							<span className="nav-item nav-link" aria-label="Membership type">
								{roleLabels[user.role] || user.role}
							</span>
							<button type="button" className="btn btn-link nav-item nav-link" onClick={logout} disabled={loggingOut}>
								{loggingOut ? 'Logging out…' : 'Log out'}
							</button>
						</>}
					</div>
				</nav>
			</header>
			<main className={location.pathname === '/' ? 'home-main' : 'container py-4 py-md-5'}>
				{authError && <div role="alert" className="alert alert-danger">{authError}</div>}
				{cartError && <div role="alert" className="alert alert-warning cart-storage-error">{cartError} <button type="button" className="btn btn-sm btn-outline-dark ml-2" onClick={clearCart}>Clear saved cart</button></div>}
				<Outlet context={{
					user, setUser, authReady, permissions, setPermissions, refreshPermissions, categories, categoriesLoading, categoryError,
					cartItems, cartCount, cartReady, cartBusy, cartError, addToCart, updateCartQuantity, removeFromCart, clearCart,
				}} />
			</main>
			<footer className={`site-footer${location.pathname === '/' ? ' home-footer' : ''}`}>
				<div className="container footer-content">
					<div className="footer-columns">
						<section className="footer-brand-column" aria-label="SAPOS Bag Of Holding">
							<Link className="footer-brand" to="/" aria-label="SAPOS Bag Of Holding home"><img src="/images/sapo-logo.jpg" alt="" /><span>SAPOS <small>Bag Of Holding</small></span></Link>
							<p>A welcoming gathering place for collectors, players, and adventurers.</p>
						</section>
						<nav className="footer-column" aria-label="Shop categories"><h2>Shop Categories</h2>{categoryLinks.map(({ label, category }) => category ? <Link key={label} to={`/products?categoryId=${encodeURIComponent(category.id)}`}>{label}</Link> : <span className="footer-unavailable" key={label} title="This category is not available in the current catalog">{label}</span>)}</nav>
						<nav className="footer-column" aria-label="Quick navigation"><h2>Quick Links</h2><Link to="/">Home</Link><Link to="/products">Catalog</Link><Link to="/cart">Shopping cart</Link>{authReady && user && <><Link to="/account">Account</Link><button type="button" className="footer-logout" onClick={logout} disabled={loggingOut}>{loggingOut ? 'Logging out…' : 'Log out'}</button></>}{authReady && !user && <><Link to="/register">Register</Link><Link to="/login">Log in</Link></>}</nav>
						<section className="footer-column footer-contact"><h2>Contact SAPOS</h2><p>408 E Cano St STE 5 &amp; 6<br />Edinburg, Texas, United States 78539</p><a href="tel:+19562704788">(956) 270-4788</a><a href="mailto:saposboh@gmail.com">saposboh@gmail.com</a></section>
					</div>
					<p className="footer-copyright">© {new Date().getFullYear()} SAPOS Bag Of Holding</p>
				</div>
			</footer>
		</>
	);
}
