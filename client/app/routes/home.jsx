import { useEffect, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { formatPrice, getJson } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';

const slides = [
	{
		image: '/images/cyberpunk.jpg',
		alt: 'SAPOS community members gathering with their trading cards at the shop',
		title: 'Welcome to SAPOS Bag Of Holding',
		text: 'A place for collectors, players, and adventurers to gather.',
		button: 'Explore the Catalog',
	},
	{
		image: '/images/one-piece.jpg',
		alt: 'Players sharing their One Piece trading card packs at SAPOS',
		title: 'Find Your Next Favorite Pack',
		text: 'Discover trading cards, sealed products, and shop favorites.',
		button: 'Shop Trading Cards',
	},
	{
		image: '/images/lorcana.jpg',
		alt: 'SAPOS customers enjoying a trading card community gathering',
		title: 'Join the Community',
		text: 'From casual players to dedicated collectors, everyone belongs at SAPOS.',
		button: 'Browse Products',
	},
	{
		image: '/images/pokemon.jpg',
		alt: 'A multigenerational group of SAPOS community members with trading cards',
		title: 'More Than a Store',
		text: 'SAPOS is where cards, tabletop fun, and community come together.',
		button: 'View the Catalog',
	},
];

const featuredCategories = [
	{ label: 'Pokemon', match: (name) => name.includes('pokemon'), image: '/images/pokemon_logo.jpg', imageClass: 'category-card-logo--pokemon', alt: 'Pokémon trading card game logo' },
	{ label: 'YuGiOh', match: (name) => name.includes('yugioh') || name.includes('yu gi oh'), image: '/images/yugioh_logo.png', imageClass: 'category-card-logo--yugioh', alt: 'Yu-Gi-Oh! trading card game logo' },
	{ label: 'Magic! The Gathering', match: (name) => name.includes('magic'), image: '/images/magic_logo.png', alt: 'Magic: The Gathering logo' },
	{ label: 'One Piece', match: (name) => name.includes('one piece'), image: '/images/one_piece_logo.png', alt: 'One Piece Card Game logo' },
	{ label: 'Accessories', match: (name) => name === 'accessories', image: null },
];

function normalizeCategoryName(name) {
	return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function HomeSlideshow() {
	const [activeSlide, setActiveSlide] = useState(0);
	const [playing, setPlaying] = useState(true);
	const [interactionPaused, setInteractionPaused] = useState(false);
	const [failedImages, setFailedImages] = useState({});
	const [reducedMotion, setReducedMotion] = useState(false);
	const pointerInside = useRef(false);
	const focusInside = useRef(false);
	const timer = useRef(null);

	useEffect(() => {
		const media = window.matchMedia('(prefers-reduced-motion: reduce)');
		const updateMotionPreference = () => {
			setReducedMotion(media.matches);
			if (media.matches) setPlaying(false);
		};
		updateMotionPreference();
		media.addEventListener('change', updateMotionPreference);
		return () => media.removeEventListener('change', updateMotionPreference);
	}, []);

	useEffect(() => {
		window.clearInterval(timer.current);
		if (!playing || reducedMotion || interactionPaused || pointerInside.current || focusInside.current) return undefined;
		timer.current = window.setInterval(() => {
			setActiveSlide((current) => (current + 1) % slides.length);
		}, 6000);
		return () => window.clearInterval(timer.current);
	}, [playing, reducedMotion, interactionPaused, activeSlide]);

	function pauseForInteraction() {
		window.clearInterval(timer.current);
	}

	function resumeAfterInteraction() {
		if (!pointerInside.current && !focusInside.current) setInteractionPaused(false);
	}

	function moveSlide(direction) {
		setActiveSlide((current) => (current + direction + slides.length) % slides.length);
	}

	const slide = slides[activeSlide];
	return (
		<section
			className="home-slideshow"
			aria-roledescription="carousel"
			aria-label="SAPOS Bag Of Holding highlights"
			onMouseEnter={() => { pointerInside.current = true; setInteractionPaused(true); pauseForInteraction(); }}
			onMouseLeave={() => { pointerInside.current = false; resumeAfterInteraction(); }}
			onFocusCapture={() => { focusInside.current = true; setInteractionPaused(true); pauseForInteraction(); }}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) {
					focusInside.current = false;
					resumeAfterInteraction();
				}
			}}
		>
			<div className={`home-slide${reducedMotion ? ' reduced-motion' : ''}`} key={activeSlide}>
				<div className="home-slide-photo">
					{failedImages[slide.image]
						? <div className="home-photo-fallback" role="img" aria-label="SAPOS Bag Of Holding community">✦</div>
						: <img
							src={slide.image}
							alt={slide.alt}
							onError={() => setFailedImages((current) => ({ ...current, [slide.image]: true }))}
						/>}
				</div>
				<div className="home-slide-copy" aria-live="polite" aria-atomic="true">
					<p className="eyebrow">COLLECT · PLAY · BELONG</p>
					<h1>{slide.title}</h1>
					<p className="home-slide-description">{slide.text}</p>
					<Link className="btn btn-primary btn-lg" to="/products">{slide.button}<span aria-hidden="true"> →</span></Link>
				</div>
			</div>
			<div className="slideshow-controls">
				<button type="button" className="slide-arrow" onClick={() => moveSlide(-1)} aria-label="Previous slide">‹</button>
				<div className="slide-dots" aria-label="Choose a slide">
					{slides.map((item, index) => <button
						key={item.image}
						type="button"
						className={`slide-dot${index === activeSlide ? ' active' : ''}`}
						aria-label={`Show slide ${index + 1}: ${item.title}`}
						aria-current={index === activeSlide ? 'true' : undefined}
						onClick={() => setActiveSlide(index)}
					/>) }
				</div>
				<button type="button" className="slide-arrow" onClick={() => moveSlide(1)} aria-label="Next slide">›</button>
				<button type="button" className="slide-play" onClick={() => setPlaying((value) => !value)} aria-label={playing ? 'Pause slideshow' : 'Play slideshow'} aria-pressed={playing}>
					{playing ? 'Pause' : 'Play'}
				</button>
			</div>
			<span className="sr-only" aria-live="polite">Slide {activeSlide + 1} of {slides.length}: {slide.title}</span>
		</section>
	);
}

export default function Home() {
	const { categories, categoriesLoading, categoryError } = useOutletContext();
	const [products, setProducts] = useState([]);
	const [productsLoading, setProductsLoading] = useState(true);
	const [productError, setProductError] = useState('');
	const categoryCards = featuredCategories.map((featured) => ({
		...featured,
		category: categories.find(({ name }) => featured.match(normalizeCategoryName(name))),
	}));

	useEffect(() => {
		const controller = new AbortController();
		getJson('/api/products', controller.signal)
			.then((data) => setProducts(data.products.slice(0, 4)))
			.catch((cause) => { if (cause.name !== 'AbortError') setProductError(cause.message); })
			.finally(() => { if (!controller.signal.aborted) setProductsLoading(false); });
		return () => controller.abort();
	}, []);

	return (
		<div className="home-page">
			<HomeSlideshow />
			<section className="home-section category-section">
				<div className="home-section-heading">
					<div><p className="eyebrow">FIND YOUR NEXT FAVORITE</p><h2>Shop by Category</h2></div>
					<Link className="text-link" to="/products">Explore the catalog <span aria-hidden="true">→</span></Link>
				</div>
				{categoryError && <p className="home-muted" role="status">Catalog categories are temporarily unavailable; category filters will return when the catalog is available.</p>}
				{categoriesLoading && categories.length === 0 && <p className="home-muted" role="status">Loading category filters…</p>}
				<div className="category-grid">
					{categoryCards.map(({ label, category, image, imageClass, alt }) => {
						const content = <>
							<span className="category-card-placeholder">
								{image
									? <img className={`category-card-logo${imageClass ? ` ${imageClass}` : ''}`} src={image} alt={alt} loading="lazy" />
									: <svg className="category-accessories-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
										<path d="M8 15.5 24 7l16 8.5v17L24 41 8 32.5z" />
										<path d="m8.5 15.5 15.5 8 15.5-8M24 24v16.5M16 11.2l16 8.5" />
									</svg>}
							</span>
							<span className="category-card-label">{label}</span>
							<span className="category-arrow" aria-hidden="true">↗</span>
						</>;
						return category
							? <Link className="category-tile" key={label} to={`/products?categoryId=${encodeURIComponent(category.id)}`}>{content}</Link>
							: <div className="category-tile category-tile-unavailable" key={label} aria-label={`${label} category is not yet available in the catalog`} title="This category is not available in the current catalog">{content}</div>;
					})}
				</div>
			</section>

			<section className="home-section featured-section">
				<div className="home-section-heading">
					<div><p className="eyebrow">DISCOVER SOMETHING NEW</p><h2>Featured Treasures</h2></div>
					<Link className="text-link" to="/products">View all products <span aria-hidden="true">→</span></Link>
				</div>
				{productError && <p className="home-muted" role="status">Featured products are temporarily unavailable. You can still browse the catalog.</p>}
				{productsLoading && <p className="home-muted" role="status">Finding featured products…</p>}
				{!productsLoading && !productError && products.length === 0 && <p className="home-muted">There are no products to feature just yet. Visit the catalog to explore.</p>}
				{!productsLoading && products.length > 0 && <div className="row">
					{products.map((product) => <div className="col-sm-6 col-lg-3 mb-4" key={product.id}>
						<article className="product-card h-100">
							<Link to={`/products/${product.id}`} className="product-card-link">
								<ProductImage src={product.imageUrl} className="product-image" loading="lazy" />
								<div className="product-card-body"><span className="category-label">{product.category}</span><h3 className="h5 mt-2 mb-2">{product.name}</h3><p className="text-muted product-description">{product.description}</p><div className="d-flex justify-content-between align-items-center"><strong className="product-price">{formatPrice(product.priceCents)}</strong><span className={product.available ? 'availability available' : 'availability unavailable'}>{product.available ? 'In stock' : 'Unavailable'}</span></div></div>
							</Link>
						</article>
					</div>)}
				</div>}
			</section>

			<section className="community-section">
				<div className="community-copy"><p className="eyebrow">THE GATHERING PLACE</p><h2>About SAPOS</h2><p>SAPOS Bag Of Holding is a welcoming home for trading card collectors, tabletop players, and curious adventurers. Whether you are building a collection, learning a new game, or stopping by to share your passion, there is a place for you here.</p><Link className="btn btn-outline-light" to="/products">Explore what we carry</Link></div>
				<div className="community-mark" aria-hidden="true"><img src="/images/sapo-logo.jpg" alt="" /></div>
			</section>

			<section className="join-section">
				<div><p className="eyebrow">YOUR ADVENTURE STARTS HERE</p><h2>Join the Adventure</h2><p>Create an account and become part of the SAPOS community.</p></div>
				<Link className="btn btn-primary btn-lg" to="/register">Create an Account <span aria-hidden="true">→</span></Link>
			</section>

			<section className="visit-section" aria-labelledby="visit-heading">
				<div className="visit-copy"><p className="eyebrow">YOUR LOCAL GATHERING PLACE</p><h2 id="visit-heading">Come Visit SAPOS!</h2><p>Whether you're hunting for your next favorite card, building a competitive deck, or meeting fellow players, there's a place for you at SAPOS Bag Of Holding.</p></div>
				<div className="visit-details">
					<p><span className="visit-icon" aria-hidden="true">⌖</span><span>408 E Cano St STE 5 &amp; 6<br />Edinburg, Texas, United States 78539</span></p>
					<p><span className="visit-icon" aria-hidden="true">☎</span><a href="tel:+19562704788">(956) 270-4788</a></p>
					<p><span className="visit-icon" aria-hidden="true">✉</span><a href="mailto:saposboh@gmail.com">saposboh@gmail.com</a></p>
					<a className="btn btn-primary" href="https://www.google.com/maps/search/?api=1&query=408+E+Cano+St+STE+5+%26+6%2C+Edinburg%2C+Texas+78539" target="_blank" rel="noreferrer">Get Directions <span aria-hidden="true">↗</span></a>
				</div>
			</section>
		</div>
	);
}
