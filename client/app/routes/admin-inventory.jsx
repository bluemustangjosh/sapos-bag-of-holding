import { useCallback, useEffect, useRef, useState } from 'react';
import { useOutletContext } from 'react-router';
import { deleteJson, formatPrice, getJson, patchJson, postJson, uploadFile } from '../api.js';
import ProductImage from '../components/ProductImage.jsx';
import { parseDollarPrice, parseNonnegativeWholeNumber, parsePositiveWholeNumber } from '../inventory-form.js';

const blankProduct = {
	sku: '', name: '', description: '', categoryId: '', priceCents: '', playerPriceCents: '',
	lowStockThreshold: '5', imageUrl: '', regularLimitEnabled: false, regularLimitUnits: '',
	playerLimitEnabled: false, playerLimitUnits: '', purchaseLimitPeriod: 'release',
	preordersEnabled: false, preordersPlayersOnly: false, releaseDate: '',
	plannedAllocation: '', preorderAllocation: '',
};

export default function AdminInventory() {
	const { user, permissions } = useOutletContext();
	const canView = permissions.includes('inventory.view') || user?.role === 'owner' || user?.role === 'super_admin';
	const canAdd = permissions.includes('inventory.products.add') || user?.role === 'owner' || user?.role === 'super_admin';
	const canEdit = permissions.includes('inventory.products.edit') || user?.role === 'owner' || user?.role === 'super_admin';
	const canArchive = permissions.includes('inventory.products.delete') || user?.role === 'owner' || user?.role === 'super_admin';
	const canAdjust = permissions.includes('inventory.quantities.adjust') || user?.role === 'owner' || user?.role === 'super_admin';
	const canCategories = permissions.includes('inventory.categories.manage') || user?.role === 'owner' || user?.role === 'super_admin';
	const canRegular = permissions.includes('pricing.regular.change') || user?.role === 'owner' || user?.role === 'super_admin';
	const canPlayer = permissions.includes('pricing.player.change') || user?.role === 'owner' || user?.role === 'super_admin';
	const canLimits = permissions.includes('preorders.limits.set') || user?.role === 'owner' || user?.role === 'super_admin';
	const canPreorders = permissions.includes('preorders.allocations.manage') || user?.role === 'owner' || user?.role === 'super_admin';
	const [query, setQuery] = useState({ search: '', categoryId: '', availability: '', lowStock: false, status: '' });
	const [inventory, setInventory] = useState({ products: [], summary: {} });
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const [editing, setEditing] = useState(null);
	const [form, setForm] = useState(blankProduct);
	const [imageFile, setImageFile] = useState(null);
	const [imagePreviewUrl, setImagePreviewUrl] = useState('');
	const [removeImage, setRemoveImage] = useState(false);
	const [initialImageUpload, setInitialImageUpload] = useState(false);
	const [fieldErrors, setFieldErrors] = useState({});
	const [saving, setSaving] = useState(false);
	const [saveStage, setSaveStage] = useState('');
	const [draggingImage, setDraggingImage] = useState(false);
	const fileInputRef = useRef(null);
	const savingRef = useRef(false);
	const [categoryName, setCategoryName] = useState('');
	const [editingCategory, setEditingCategory] = useState(null);
	const [history, setHistory] = useState([]);

	useEffect(() => {
		if (!imageFile) {
			setImagePreviewUrl('');
			return undefined;
		}
		const previewUrl = URL.createObjectURL(imageFile);
		setImagePreviewUrl(previewUrl);
		return () => URL.revokeObjectURL(previewUrl);
	}, [imageFile]);

	const refresh = useCallback(async (signal) => {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) if (value) params.set(key, String(value));
		const [result, categoryResult] = await Promise.all([
			getJson(`/api/admin/inventory${params.size ? `?${params}` : ''}`, signal),
			getJson('/api/categories', signal),
		]);
		setInventory(result);
		setCategories(categoryResult.categories);
	}, [query]);

	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		setError('');
		refresh(controller.signal)
			.catch((cause) => { if (cause.name !== 'AbortError') setError(cause.message); })
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [refresh]);

	async function submitProduct(event) {
		event.preventDefault();
		setError('');
		setNotice('');

		const validation = {};
		const regularPrice = canRegular ? parseDollarPrice(form.priceCents, 'Regular price', { optional: !editing || editing.status !== 'active' }) : null;
		const playerPrice = canPlayer ? parseDollarPrice(form.playerPriceCents, 'Player price', { optional: true }) : null;
		const lowStockThreshold = canEdit ? parseNonnegativeWholeNumber(form.lowStockThreshold, 'Low-stock threshold') : null;
		const regularLimitUnits = canLimits && form.regularLimitEnabled
			? parsePositiveWholeNumber(form.regularLimitUnits, 'Regular customer limit')
			: { value: null, error: null };
		const playerLimitUnits = canLimits && form.playerLimitEnabled
			? parsePositiveWholeNumber(form.playerLimitUnits, 'Player customer limit')
			: { value: null, error: null };
		const plannedAllocation = canPreorders && form.preordersEnabled
			? parseNonnegativeWholeNumber(form.plannedAllocation, 'Planned allocation')
			: { value: null, error: null };
		const preorderAllocation = canPreorders && form.preordersEnabled
			? parseNonnegativeWholeNumber(form.preorderAllocation, 'Preorder allocation')
			: { value: null, error: null };
		if (regularPrice?.error) validation.priceCents = regularPrice.error;
		if (playerPrice?.error) validation.playerPriceCents = playerPrice.error;
		if (lowStockThreshold?.error) validation.lowStockThreshold = lowStockThreshold.error;
		if (regularLimitUnits.error) validation.regularLimitUnits = regularLimitUnits.error;
		if (playerLimitUnits.error) validation.playerLimitUnits = playerLimitUnits.error;
		if (plannedAllocation.error) validation.plannedAllocation = plannedAllocation.error;
		if (preorderAllocation.error) validation.preorderAllocation = preorderAllocation.error;
		if (canPreorders && form.preordersEnabled) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(form.releaseDate)
				|| Number.isNaN(Date.parse(`${form.releaseDate}T00:00:00Z`))
				|| new Date(`${form.releaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== form.releaseDate) {
				validation.releaseDate = 'Release date must be a real calendar date.';
			}
			if (plannedAllocation.value !== null && preorderAllocation.value !== null
				&& preorderAllocation.value > plannedAllocation.value) {
				validation.preorderAllocation = 'Preorder allocation cannot exceed the planned allocation.';
			}
		}
		setFieldErrors(validation);
		if (Object.keys(validation).length) {
			setError(Object.values(validation).join(' '));
			return;
		}

		const payload = {};
		if (!editing) {
			Object.assign(payload, { sku: form.sku, name: form.name, description: form.description, categoryId: Number(form.categoryId) });
			if (canEdit) {
				payload.lowStockThreshold = lowStockThreshold.value;
				if (!imageFile) payload.imageUrl = form.imageUrl.trim() || null;
			}
			if (canLimits) {
				payload.regularLimitEnabled = form.regularLimitEnabled;
				payload.regularLimitUnits = regularLimitUnits.value;
				payload.playerLimitEnabled = form.playerLimitEnabled;
				payload.playerLimitUnits = playerLimitUnits.value;
				payload.purchaseLimitPeriod = form.purchaseLimitPeriod;
			}
			if (canPreorders) {
				payload.preordersEnabled = form.preordersEnabled;
				payload.preordersPlayersOnly = form.preordersEnabled && form.preordersPlayersOnly;
				if (form.preordersEnabled) {
					payload.releaseDate = form.releaseDate;
					payload.plannedAllocation = plannedAllocation.value;
					payload.preorderAllocation = preorderAllocation.value;
				}
			}
		} else {
			if (canEdit) {
				for (const key of ['sku', 'name', 'description']) if (form[key] !== editing[key]) payload[key] = form[key];
				if (form.lowStockThreshold !== String(editing.lowStockThreshold)) payload.lowStockThreshold = lowStockThreshold.value;
				const currentExternalImage = editing.imageUrl?.startsWith('/api/product-images/') ? '' : editing.imageUrl || '';
				if (!imageFile && !removeImage && form.imageUrl.trim() && form.imageUrl !== currentExternalImage) payload.imageUrl = form.imageUrl.trim();
			}
			if (canCategories && form.categoryId !== String(editing.categoryId)) payload.categoryId = Number(form.categoryId);
		}
		if (canRegular && (!editing || form.priceCents !== (editing.priceCents == null ? '' : (editing.priceCents / 100).toFixed(2)))) payload.priceCents = regularPrice.value;
		if (canPlayer && (!editing || form.playerPriceCents !== (editing.playerPriceCents == null ? '' : (editing.playerPriceCents / 100).toFixed(2)))) payload.playerPriceCents = playerPrice.value;
		if (editing && canLimits) {
			for (const key of ['regularLimitEnabled', 'playerLimitEnabled']) if (form[key] !== editing[key]) payload[key] = form[key];
			for (const [key, enabledKey] of [['regularLimitUnits', 'regularLimitEnabled'], ['playerLimitUnits', 'playerLimitEnabled']]) {
				const current = editing[key] == null ? '' : String(editing[key]);
				if (form[key] !== current) payload[key] = form[enabledKey] ? (key === 'regularLimitUnits' ? regularLimitUnits.value : playerLimitUnits.value) : null;
			}
			if (form.purchaseLimitPeriod !== editing.purchaseLimitPeriod) payload.purchaseLimitPeriod = form.purchaseLimitPeriod;
		}
		if (editing && canPreorders) {
			for (const key of ['preordersEnabled', 'preordersPlayersOnly']) if (form[key] !== editing[key]) payload[key] = form.preordersEnabled ? form[key] : (key === 'preordersPlayersOnly' ? false : form[key]);
			for (const key of ['releaseDate', 'plannedAllocation', 'preorderAllocation']) {
				const current = editing[key] == null ? '' : String(editing[key]);
				if (form[key] !== current) {
					const values = { plannedAllocation: plannedAllocation.value, preorderAllocation: preorderAllocation.value };
					payload[key] = key === 'releaseDate' ? (form[key] || null) : (form.preordersEnabled ? values[key] : null);
				}
			}
		}
		if (editing && !Object.keys(payload).length && !imageFile && !removeImage) {
			setError('Make a product change before saving.');
			return;
		}
		if (savingRef.current) return;
		savingRef.current = true;
		setSaving(true);

		const submittedForm = { ...form };
		const selectedImage = imageFile;
		const shouldRemoveImage = removeImage;
		let createdProduct = null;
		let savedProduct = editing;
		let productFieldsSaved = Boolean(editing && !Object.keys(payload).length);
		let successMessage = 'Product saved.';
		try {
			if (editing) {
				if (Object.keys(payload).length) {
					setSaveStage('Saving product details…');
					const result = await patchJson(`/api/admin/products/${editing.id}`, payload);
					savedProduct = result.product;
					productFieldsSaved = true;
					setEditing(savedProduct);
				}
			} else {
				setSaveStage('Saving product…');
				const result = await postJson('/api/admin/products', payload);
				createdProduct = result.product;
				savedProduct = createdProduct;
				productFieldsSaved = true;
			}
			if (selectedImage) {
				setSaveStage('Uploading image…');
				const result = await uploadFile(`/api/admin/products/${savedProduct.id}/image`, selectedImage);
				savedProduct = result.product;
				setEditing(savedProduct);
				successMessage = 'Product and image saved.';
			} else if (shouldRemoveImage && editing) {
				setSaveStage('Removing image…');
				const result = await deleteJson(`/api/admin/products/${savedProduct.id}/image`);
				savedProduct = result.product;
				setEditing(savedProduct);
				successMessage = 'Product saved and image removed.';
			}
			setEditing(null);
			setForm(blankProduct);
			setImageFile(null);
			setRemoveImage(false);
			setInitialImageUpload(false);
			setFieldErrors({});
		} catch (cause) {
			if (createdProduct && selectedImage) {
				setEditing(createdProduct);
				setForm(submittedForm);
				setImageFile(selectedImage);
				setRemoveImage(false);
				setInitialImageUpload(true);
				setError(`The product was created, but its image upload failed: ${cause.message} Save again to retry the image; the product will not be created again.`);
			} else if (editing && productFieldsSaved && (selectedImage || shouldRemoveImage)) {
				setEditing(savedProduct);
				const message = Object.keys(payload).length ? 'Product details were saved, but' : 'The image';
				setError(`${message} ${selectedImage ? 'replacement' : 'removal'} failed: ${cause.message} The previous image, if any, is unchanged; save again to retry.`);
			} else if (!editing && !createdProduct && (!cause.status || cause.status >= 500)) {
				setError(`The server did not confirm whether the product was created. Check inventory for SKU "${form.sku}" before retrying. ${cause.message}`);
			} else {
				setError(cause.message);
			}
			return;
		} finally {
			savingRef.current = false;
			setSaving(false);
			setSaveStage('');
		}
		setNotice(successMessage);
		try {
			await refresh();
		} catch (cause) {
			setError(`Product was saved, but the inventory list could not be refreshed: ${cause.message}`);
		}
	}

	function beginEdit(product, allowInitialImageUpload = false) {
		setError('');
		setNotice('');
		setEditing(product);
		setInitialImageUpload(allowInitialImageUpload);
		setFieldErrors({});
		setForm({ sku: product.sku, name: product.name, description: product.description, categoryId: String(product.categoryId),
			priceCents: product.priceCents === null ? '' : (product.priceCents / 100).toFixed(2),
			playerPriceCents: product.playerPriceCents === null || product.playerPriceCents === undefined ? '' : (product.playerPriceCents / 100).toFixed(2),
			lowStockThreshold: String(product.lowStockThreshold), imageUrl: product.imageUrl?.startsWith('/api/product-images/') ? '' : product.imageUrl || '',
			regularLimitEnabled: product.regularLimitEnabled, regularLimitUnits: product.regularLimitUnits == null ? '' : String(product.regularLimitUnits),
			playerLimitEnabled: product.playerLimitEnabled, playerLimitUnits: product.playerLimitUnits == null ? '' : String(product.playerLimitUnits),
			purchaseLimitPeriod: product.purchaseLimitPeriod || 'release', preordersEnabled: product.preordersEnabled,
			preordersPlayersOnly: product.preordersPlayersOnly, releaseDate: product.releaseDate || '',
			plannedAllocation: product.plannedAllocation == null ? '' : String(product.plannedAllocation),
			preorderAllocation: product.preorderAllocation == null ? '' : String(product.preorderAllocation) });
		setImageFile(null);
		setRemoveImage(false);
	}

	function updateFormField(key, value) {
		setError('');
		setForm((current) => ({ ...current, [key]: value }));
		setFieldErrors((current) => {
			if (!current[key]) return current;
			const next = { ...current };
			delete next[key];
			return next;
		});
	}

	function setSelectedImage(file) {
		setError('');
		setNotice('');
		if (!file) return;
		if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
			setError('Choose a JPEG, PNG, or WebP image no larger than 5 MiB.');
			return;
		}
		setImageFile(file);
		setRemoveImage(false);
		setForm((current) => ({ ...current, imageUrl: '' }));
	}

	function selectImage(event) {
		setSelectedImage(event.target.files?.[0] || null);
		event.target.value = '';
	}

	function dropImage(event) {
		event.preventDefault();
		setDraggingImage(false);
		if (!saving) setSelectedImage(event.dataTransfer.files?.[0] || null);
	}

	function removeSelectedImage() {
		setError('');
		setNotice('');
		setImageFile(null);
		setForm((current) => ({ ...current, imageUrl: '' }));
		setRemoveImage(Boolean(editing?.imageUrl));
	}

	function keepCurrentImage() {
		setImageFile(null);
		setRemoveImage(false);
		setForm((current) => ({ ...current, imageUrl: editing?.imageUrl?.startsWith('/api/product-images/') ? '' : editing?.imageUrl || '' }));
	}

	function changeExternalImageUrl(value) {
		updateFormField('imageUrl', value);
		if (value.trim()) {
			setImageFile(null);
			setRemoveImage(false);
		}
	}

	async function statusAction(product, action) {
		if (editing?.id === product.id) {
			setNotice('');
			setError("Save or cancel this product's edits before changing its status.");
			return;
		}
		if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} ${product.name}?`)) return;
		try { await postJson(`/api/admin/products/${product.id}/${action}`); setNotice(`Product ${action === 'restore' ? 'restored' : `${action}d`}.`); await refresh(); }
		catch (cause) { setError(cause.message); }
	}

	async function adjust(product) {
		const delta = Number(window.prompt(`Signed quantity change for ${product.name}:`));
		if (!Number.isSafeInteger(delta) || delta === 0) return;
		const reason = window.prompt('Reason for this adjustment:');
		if (!reason?.trim()) return;
		try { await postJson(`/api/admin/products/${product.id}/adjustments`, { delta, reason }); setNotice('Inventory adjusted.'); await refresh(); }
		catch (cause) { setError(cause.message); }
	}

	async function saveCategory(event) {
		event.preventDefault();
		try {
			if (editingCategory) await patchJson(`/api/admin/categories/${editingCategory.id}`, { name: categoryName });
			else await postJson('/api/admin/categories', { name: categoryName });
			setCategoryName(''); setEditingCategory(null); setNotice(editingCategory ? 'Category updated.' : 'Category created.'); await refresh();
		}
		catch (cause) { setError(cause.message); }
	}

	async function showHistory(product) {
		try {
			const result = await getJson(`/api/admin/products/${product.id}/adjustments`);
			setHistory(result.adjustments);
			setNotice(`Adjustment history for ${product.name} is shown below.`);
		} catch (cause) { setError(cause.message); }
	}

	if (!canView) return <section><h1 className="page-title">Inventory</h1><p>You do not have permission to view inventory.</p></section>;

	return <section>
		<p className="eyebrow">STAFF</p><h1 className="page-title">Inventory dashboard</h1>
		<div className="row mb-4">
			{[['Total products', inventory.summary.totalProducts], ['Units in stock', inventory.summary.unitsInStock], ['Low stock', inventory.summary.lowStockProducts], ['Out of stock', inventory.summary.outOfStockProducts]].map(([label, value]) => <div key={label} className="col-sm-6 col-lg-3 mb-3"><div className="filter-panel"><span>{label}</span><strong className="d-block h3 mb-0">{value ?? 0}</strong></div></div>)}
		</div>
		<div className="filter-panel form-row mb-4">
			<div className="form-group col-md-4"><label htmlFor="inventory-search">Search name or SKU</label><input id="inventory-search" className="form-control" value={query.search} onChange={(event) => setQuery({ ...query, search: event.target.value })} /></div>
			<div className="form-group col-md-2"><label htmlFor="inventory-category">Category</label><select id="inventory-category" className="form-control" value={query.categoryId} onChange={(event) => setQuery({ ...query, categoryId: event.target.value })}><option value="">All</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></div>
			<div className="form-group col-md-2"><label htmlFor="availability">Availability</label><select id="availability" className="form-control" value={query.availability} onChange={(event) => setQuery({ ...query, availability: event.target.value })}><option value="">All</option><option value="in_stock">In stock</option><option value="out_of_stock">Out of stock</option></select></div>
			<div className="form-group col-md-2"><label htmlFor="product-status">Status</label><select id="product-status" className="form-control" value={query.status} onChange={(event) => setQuery({ ...query, status: event.target.value })}><option value="">All</option>{['draft', 'active', 'archived'].map((status) => <option key={status} value={status}>{status}</option>)}</select></div>
			<div className="form-group col-md-2"><label htmlFor="low-stock">Low stock</label><select id="low-stock" className="form-control" value={String(query.lowStock)} onChange={(event) => setQuery({ ...query, lowStock: event.target.value === 'true' })}><option value="false">All</option><option value="true">Only low stock</option></select></div>
		</div>
		{(canAdd || editing) && <form className="filter-panel mb-4" onSubmit={submitProduct}>
			<h2 className="h4">{editing ? `Edit ${editing.name}` : 'Add draft product'}</h2>
			<div className="form-row">
				{[['SKU', 'sku'], ['Name', 'name'], ['Description', 'description']].map(([label, key]) => <div className="form-group col-md-4" key={key}><label htmlFor={`product-${key}`}>{label}</label><input required disabled={saving || (editing ? !canEdit : !canAdd)} className="form-control" id={`product-${key}`} value={form[key]} onChange={(event) => updateFormField(key, event.target.value)} /></div>)}
				<div className="form-group col-md-4"><label htmlFor="product-category">Category</label><select required disabled={saving || (editing ? !canCategories : !canAdd)} className="form-control" id="product-category" value={form.categoryId} onChange={(event) => updateFormField('categoryId', event.target.value)}><option value="">Choose category</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></div>
				{canRegular && <div className="form-group col-md-4">
					<label htmlFor="regular-price">Regular price</label>
					<div className="input-group"><div className="input-group-prepend"><span className="input-group-text" aria-hidden="true">$</span></div><input disabled={saving} className="form-control" id="regular-price" type="text" inputMode="decimal" value={form.priceCents} aria-invalid={Boolean(fieldErrors.priceCents)} aria-describedby={`regular-price-help${fieldErrors.priceCents ? ' regular-price-error' : ''}`} onChange={(event) => updateFormField('priceCents', event.target.value)} /></div>
					<small className="form-text text-muted" id="regular-price-help">Enter dollars, for example 19.95. Leave blank for an unpriced draft; Active products require a Regular price.</small>
					{fieldErrors.priceCents && <small className="form-text text-danger" id="regular-price-error">{fieldErrors.priceCents}</small>}
				</div>}
				{canPlayer && <div className="form-group col-md-4">
					<label htmlFor="player-price">Player price</label>
					<div className="input-group"><div className="input-group-prepend"><span className="input-group-text" aria-hidden="true">$</span></div><input disabled={saving} className="form-control" id="player-price" type="text" inputMode="decimal" value={form.playerPriceCents} aria-invalid={Boolean(fieldErrors.playerPriceCents)} aria-describedby={`player-price-help${fieldErrors.playerPriceCents ? ' player-price-error' : ''}`} onChange={(event) => updateFormField('playerPriceCents', event.target.value)} /></div>
					<small className="form-text text-muted" id="player-price-help">Optional. Players without a Player price pay the Regular price.</small>
					{fieldErrors.playerPriceCents && <small className="form-text text-danger" id="player-price-error">{fieldErrors.playerPriceCents}</small>}
				</div>}
				<div className="form-group col-md-4">
					<label htmlFor="low-threshold">Low-stock threshold</label>
					<input disabled={saving || !canEdit} className="form-control" id="low-threshold" type="text" inputMode="numeric" value={form.lowStockThreshold} aria-invalid={Boolean(fieldErrors.lowStockThreshold)} aria-describedby={`low-threshold-help${fieldErrors.lowStockThreshold ? ' low-threshold-error' : ''}`} onChange={(event) => updateFormField('lowStockThreshold', event.target.value)} />
					<small className="form-text text-muted" id="low-threshold-help">A nonnegative whole number of units; the default is 5.</small>
					{fieldErrors.lowStockThreshold && <small className="form-text text-danger" id="low-threshold-error">{fieldErrors.lowStockThreshold}</small>}
				</div>
				{(editing || canAdd) && (canLimits || canPreorders) && <div className="col-12"><section className="filter-panel mt-2" aria-labelledby="purchase-settings-title">
					<h3 className="h5" id="purchase-settings-title">Purchase Restrictions and Preorder Settings</h3>
					{canLimits && <fieldset disabled={saving}><legend className="h6">Customer purchase limits</legend>
						<div className="form-row">
							<div className="form-group col-md-6"><div className="custom-control custom-checkbox"><input id="regular-limit-enabled" className="custom-control-input" type="checkbox" checked={form.regularLimitEnabled} onChange={(event) => updateFormField('regularLimitEnabled', event.target.checked)} /><label className="custom-control-label" htmlFor="regular-limit-enabled">Enable Regular customer purchase limit</label></div>{form.regularLimitEnabled && <><label htmlFor="regular-limit-units">Maximum units per Regular customer</label><input id="regular-limit-units" className="form-control" type="number" min="1" step="1" value={form.regularLimitUnits} aria-invalid={Boolean(fieldErrors.regularLimitUnits)} onChange={(event) => updateFormField('regularLimitUnits', event.target.value)} />{fieldErrors.regularLimitUnits && <small className="form-text text-danger">{fieldErrors.regularLimitUnits}</small>}</>}</div>
							<div className="form-group col-md-6"><div className="custom-control custom-checkbox"><input id="player-limit-enabled" className="custom-control-input" type="checkbox" checked={form.playerLimitEnabled} onChange={(event) => updateFormField('playerLimitEnabled', event.target.checked)} /><label className="custom-control-label" htmlFor="player-limit-enabled">Enable Player purchase limit</label></div>{form.playerLimitEnabled && <><label htmlFor="player-limit-units">Maximum units per Player</label><input id="player-limit-units" className="form-control" type="number" min="1" step="1" value={form.playerLimitUnits} aria-invalid={Boolean(fieldErrors.playerLimitUnits)} onChange={(event) => updateFormField('playerLimitUnits', event.target.value)} />{fieldErrors.playerLimitUnits && <small className="form-text text-danger">{fieldErrors.playerLimitUnits}</small>}</>}</div>
							{(form.regularLimitEnabled || form.playerLimitEnabled) && <div className="form-group col-md-6"><label htmlFor="purchase-limit-period">Purchase limit period</label><select id="purchase-limit-period" className="form-control" value={form.purchaseLimitPeriod} onChange={(event) => updateFormField('purchaseLimitPeriod', event.target.value)}><option value="release">Per release</option><option value="lifetime">Lifetime per product</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select><small className="form-text text-muted">Calendar periods use the store timezone (America/Chicago).</small></div>}
						</div>
					</fieldset>}
					{canPreorders && <fieldset disabled={saving} className="mt-3"><legend className="h6">Preorder allocation</legend>
						<div className="custom-control custom-checkbox mb-3"><input id="preorders-enabled" className="custom-control-input" type="checkbox" checked={form.preordersEnabled} onChange={(event) => updateFormField('preordersEnabled', event.target.checked)} /><label className="custom-control-label" htmlFor="preorders-enabled">Enable preorders</label></div>
						{form.preordersEnabled && <><div className="custom-control custom-checkbox mb-3"><input id="preorders-players-only" className="custom-control-input" type="checkbox" checked={form.preordersPlayersOnly} onChange={(event) => updateFormField('preordersPlayersOnly', event.target.checked)} /><label className="custom-control-label" htmlFor="preorders-players-only">Restrict preorders exclusively to Players</label></div>
						<div className="form-row"><div className="form-group col-md-4"><label htmlFor="release-date">Product release date</label><input required id="release-date" className="form-control" type="date" value={form.releaseDate} aria-invalid={Boolean(fieldErrors.releaseDate)} onChange={(event) => updateFormField('releaseDate', event.target.value)} />{fieldErrors.releaseDate && <small className="form-text text-danger">{fieldErrors.releaseDate}</small>}</div>
						<div className="form-group col-md-4"><label htmlFor="planned-allocation">Total planned allocation</label><input required id="planned-allocation" className="form-control" type="number" min="0" step="1" value={form.plannedAllocation} aria-invalid={Boolean(fieldErrors.plannedAllocation)} onChange={(event) => updateFormField('plannedAllocation', event.target.value)} />{fieldErrors.plannedAllocation && <small className="form-text text-danger">{fieldErrors.plannedAllocation}</small>}</div>
						<div className="form-group col-md-4"><label htmlFor="preorder-allocation">Preorder allocation</label><input required id="preorder-allocation" className="form-control" type="number" min="0" step="1" max={form.plannedAllocation || undefined} value={form.preorderAllocation} aria-invalid={Boolean(fieldErrors.preorderAllocation)} onChange={(event) => updateFormField('preorderAllocation', event.target.value)} />{fieldErrors.preorderAllocation && <small className="form-text text-danger">{fieldErrors.preorderAllocation}</small>}</div></div>
						{Number(form.plannedAllocation) >= 0 && Number(form.preorderAllocation) >= 0 && <div aria-label={`Inventory allocation: ${form.preorderAllocation || 0} preorder units and ${Math.max(0, Number(form.plannedAllocation || 0) - Number(form.preorderAllocation || 0))} release-day units`} className="mb-3"><div className="progress" role="img"><div className="progress-bar bg-info" style={{ width: `${Number(form.plannedAllocation) ? Math.min(100, Number(form.preorderAllocation) / Number(form.plannedAllocation) * 100) : 0}%` }} /><div className="progress-bar bg-success" style={{ width: `${Number(form.plannedAllocation) ? Math.min(100, Math.max(0, Number(form.plannedAllocation) - Number(form.preorderAllocation)) / Number(form.plannedAllocation) * 100) : 0}%` }} /></div><small className="form-text text-muted">Preorder: {form.preorderAllocation || 0}; release day: {Math.max(0, Number(form.plannedAllocation || 0) - Number(form.preorderAllocation || 0))}. Unused preorder allocation is not automatically released.</small></div>}</>}
					</fieldset>}
				</section></div>}
				{((editing && (canEdit || initialImageUpload)) || (!editing && canAdd)) && <div className="form-group col-12 col-md-8">
					<p className="font-weight-bold mb-2">Product image</p>
					<div className={`product-image-dropzone${draggingImage ? ' product-image-dropzone--active' : ''}`} onDragOver={(event) => { event.preventDefault(); if (!saving) setDraggingImage(true); }} onDragLeave={() => setDraggingImage(false)} onDrop={dropImage}>
						{imagePreviewUrl || (!removeImage && editing?.imageUrl)
							? <ProductImage src={imagePreviewUrl || editing.imageUrl} className="inventory-image-preview" alt={imageFile ? 'Selected product image preview' : `${editing?.name || 'Product'} image`} />
							: <p className="mb-2">{removeImage ? 'This image will be removed when you save.' : 'Drop a JPEG, PNG, or WebP image here.'}</p>}
						<p className="small text-muted mb-2">{draggingImage ? 'Release to select this image.' : 'Images up to 5 MiB. Select a file or drag it here.'}</p>
						<input ref={fileInputRef} hidden id="product-image-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={selectImage} />
						<div className="d-flex flex-wrap align-items-center">
							<button className="btn btn-sm btn-outline-primary mr-2 mb-1" type="button" disabled={saving} onClick={() => fileInputRef.current?.click()}>{imageFile || editing?.imageUrl ? 'Replace Image' : 'Choose Image'}</button>
							{(imageFile || editing?.imageUrl) && !removeImage && <button className="btn btn-sm btn-outline-danger mr-2 mb-1" type="button" disabled={saving} onClick={removeSelectedImage}>Remove Image</button>}
							{(removeImage || (imageFile && editing?.imageUrl)) && <button className="btn btn-sm btn-outline-secondary mb-1" type="button" disabled={saving} onClick={keepCurrentImage}>Keep current image</button>}
						</div>
						{imageFile && <small className="d-block mt-2">Selected: {imageFile.name}. Save the product to upload it.</small>}
						{removeImage && <small className="d-block mt-2">The current image will remain until you save.</small>}
					</div>
					{canEdit && <details className="mt-3">
						<summary>Use an external image URL instead</summary>
						<label className="mt-2" htmlFor="image-url">Approved HTTPS image URL</label>
						<input disabled={saving} className="form-control" id="image-url" type="url" value={form.imageUrl} onChange={(event) => changeExternalImageUrl(event.target.value)} />
						<small className="form-text text-muted">{editing?.imageUrl ? 'Use an HTTPS URL from an approved image host. Leave unchanged to keep the current image; use Remove Image to remove it.' : 'Use an HTTPS URL from an approved image host. Leave blank if the product should have no external image.'}</small>
					</details>}
				</div>}
			</div>
			{saving && <div className="image-save-status" role="status"><progress aria-label={saveStage} /> <span>{saveStage} Keep this page open.</span></div>}
			<button className="btn btn-primary" type="submit" disabled={saving}>{saving ? saveStage : editing ? 'Save product' : 'Create draft'}</button>
			{editing && <button className="btn btn-link" type="button" disabled={saving} onClick={() => { setEditing(null); setForm(blankProduct); setImageFile(null); setRemoveImage(false); setInitialImageUpload(false); setFieldErrors({}); }}>Cancel</button>}
		</form>}
		{canCategories && <><form className="filter-panel mb-4" onSubmit={saveCategory}><h2 className="h5">{editingCategory ? 'Edit category' : 'Add category'}</h2><div className="form-row"><div className="form-group col-md-6"><label htmlFor="new-category">Category name</label><input required maxLength="100" id="new-category" className="form-control" value={categoryName} onChange={(event) => setCategoryName(event.target.value)} /></div></div><button className="btn btn-outline-primary" type="submit">{editingCategory ? 'Save category' : 'Create category'}</button>{editingCategory && <button className="btn btn-link" type="button" onClick={() => { setEditingCategory(null); setCategoryName(''); }}>Cancel</button>}</form><ul className="list-group mb-4">{categories.map((category) => <li className="list-group-item d-flex justify-content-between" key={category.id}>{category.name}<button className="btn btn-sm btn-outline-primary" type="button" onClick={() => { setEditingCategory(category); setCategoryName(category.name); }}>Edit</button></li>)}</ul></>}
		{notice && <div role="status" className="alert alert-success">{notice}</div>}{error && <div role="alert" className="alert alert-danger">{error}</div>}
		{loading && <p role="status">Loading inventory…</p>}
		{!loading && !inventory.products.length && <p className="state-message">No products match these filters.</p>}
		{!loading && inventory.products.length > 0 && <div className="table-responsive"><table className="table table-striped"><thead><tr><th>SKU</th><th>Product</th><th>Category</th><th>Regular</th>{canPlayer && <th>Player</th>}<th>Quantity</th><th>Status</th><th>Actions</th></tr></thead><tbody>{inventory.products.map((product) => <tr key={product.id}><td>{product.sku}</td><td><ProductImage src={product.imageUrl} className="inventory-image-thumb" alt="" />{product.name}</td><td>{product.category}</td><td>{product.priceCents === null ? '—' : formatPrice(product.priceCents)}</td>{canPlayer && <td>{product.playerPriceCents == null ? '—' : formatPrice(product.playerPriceCents)}</td>}<td>{product.quantity}</td><td>{product.status}</td><td className="text-nowrap">		{(canEdit || canCategories || canRegular || canPlayer || canLimits || canPreorders) && <button className="btn btn-sm btn-outline-primary mr-1" onClick={() => beginEdit(product)}>Edit</button>}{canEdit && <>{product.status === 'draft' && <button className="btn btn-sm btn-success mr-1" onClick={() => statusAction(product, 'publish')}>Publish</button>}{product.status === 'archived' && <button className="btn btn-sm btn-secondary mr-1" onClick={() => statusAction(product, 'restore')}>Restore</button>}</>}{canArchive && product.status === 'active' && <button className="btn btn-sm btn-outline-danger mr-1" onClick={() => statusAction(product, 'archive')}>Archive</button>}{canAdjust && <button className="btn btn-sm btn-outline-dark mr-1" onClick={() => adjust(product)}>Adjust stock</button>}{canAdjust && <button className="btn btn-sm btn-outline-secondary" onClick={() => showHistory(product)}>History</button>}</td></tr>)}</tbody></table></div>}
		{history.length > 0 && <section className="filter-panel mt-4"><h2 className="h5">Inventory adjustment history</h2><ul>{history.map((item) => <li key={item.id}>{item.createdAt}: {item.previousQuantity} {item.adjustment > 0 ? '+' : ''}{item.adjustment} = {item.resultingQuantity}; {item.reason} (actor {item.actorUserId})</li>)}</ul></section>}
	</section>;
}
