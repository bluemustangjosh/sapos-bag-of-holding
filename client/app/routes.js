import { index, route } from '@react-router/dev/routes';

export default [
	index('routes/home.jsx'),
	route('products', 'routes/products.jsx'),
	route('products/:id', 'routes/product-detail.jsx'),
	route('cart', 'routes/cart.jsx'),
	route('checkout', 'routes/checkout.jsx'),
	route('register', 'routes/register.jsx'),
	route('login', 'routes/login.jsx'),
	route('account', 'routes/account.jsx'),
	route('admin/accounts', 'routes/admin-accounts.jsx'),
	route('admin/employees', 'routes/admin-employees.jsx'),
	route('admin/owners', 'routes/admin-owners.jsx'),
	route('admin/audit-logs', 'routes/admin-audit-logs.jsx'),
	route('admin', 'routes/admin-inventory.jsx'),
];
