# Design

## The app

SAPOS Bag Of Holding is a card shop website for visitors who want to browse trading cards and related merchandise, customers who manage their accounts, and administrators who will maintain the store. Stage One established the SPA, API, database, seeded product catalog, and public browsing experience. Stage Two includes account management and authentication, inventory management and Player pricing, shopping-cart and payment-free checkout, and the approved foundation for purchase restrictions and preorder allocations. Payment processing and order fulfillment remain later milestones. Product categories can cover multiple trading card games, sealed products, individual cards, accessories, and other merchandise; the catalog is not limited to Pokémon.

## User roles

- **Public visitor:** Can browse and search the storefront without an account. Can register a Regular account but cannot access administration or modify products.
- **Regular customer:** Can log in and manage their own personal profile. Cannot access administrator operations or player-only benefits.
- **Player customer:** Has Regular customer behavior, receives configured Player pricing, and may qualify for Player-only preorder products. An Administrator with the corresponding individual customer-management permission, an Owner, or a Super Administrator may promote/demote Player status.
- **Administrator (employee):** Uses their own account credentials. In Milestone 1, Administrator accounts are operator-provisioned; from Milestone 2 onward, Owners/Super Administrators may promote an existing Regular or Player account. A newly promoted Administrator has no administrative permissions by default. Each employee's permission set is individual; administrators with the same role may have different access.
- **Store Owner:** Has all business-management permissions, including business permissions added in future milestones. Does not require individual permission assignments. Only a Super Administrator may grant or revoke Owner status. This application role does not transfer independent ownership of the store's business data or payment accounts.
- **Super Administrator:** Inherits every current and future application permission available to an Owner, and additionally manages Owner privileges, system settings, and application integrations. Does not require individual permission assignments. Provisioning and recovery are restricted to a trusted server-side operator process; no website endpoint can grant, revoke, or modify this role.

The role hierarchy is Level 5 Super Administrator (`super_admin`), Level 4 Store Owner (`owner`), Level 3 Administrator (`administrator`), Level 2 Player (`player`), and Level 1 Regular (`regular`). The levels describe the hierarchy and are not numeric authorization values. Owners and Administrators cannot restrict, demote, or modify Super Administrator privileges.

## Milestone scope

### Stage One — preserve existing functionality

- React Router SPA client and Express JSON API with the documented technology stack.
- SQLite database with the documented schema, versioned migrations, and repeatable fictional category/product seed data.
- Responsive public homepage with a four-slide accessible storefront carousel, category links backed by existing catalog filters, API-backed featured products, community information, registration call to action, and shared branded footer/navigation.
- Homepage category showcase presents exactly Pokemon, YuGiOh, Magic! The Gathering, One Piece, and Accessories in that order. Use the approved local category logos for Pokemon, YuGiOh, Magic! The Gathering, and One Piece when available; retain a branded placeholder for Accessories until its artwork is provided. Categories link to existing matching catalog categories without creating or renaming database categories, and unmatched labels remain informational until backend category data exists.
- Homepage includes the official store address, telephone, email, and directions in a Visit SAPOS section. The responsive charcoal/cream/gold footer has four columns for branding, shop categories, authentication-aware quick navigation, and official contact details. Do not invent hours or social accounts.
- Public product catalog and detail pages backed by database reads through the API.
- Product names, descriptions, prices, category names, optional images, derived availability, name search, and category filtering.
- Loading, empty, not-found, and error states.

### Stage Two, Milestone 1 — account management and authentication

- Regular, Player, and Administrator roles; public registration always creates a Regular account.
- Secure login/logout, personal profile management, server-side sessions, CSRF protection, and login/registration rate limiting.
- Administrator-only promotion of Regular accounts to Player and demotion of Players to Regular.
- Trusted server-side provisioning of Administrator accounts.
- Migration 002 preserves existing user IDs and password hashes, maps the old admin flag to the new role, and does not invent profile data.
- Inventory CRUD, player pricing, preorders, checkout, and payment processing are not part of this milestone.

### Stage Two, Milestone 2 — management hierarchy and individual employee permissions

- Add Owner and Super Administrator roles alongside Regular, Player, and Administrator.
- Let Owners and Super Administrators find existing Regular or Player customers and promote them to Administrator; promotion replaces the customer role and new employees receive no administrative permissions.
- Let Owners and Super Administrators configure Yes/No business permissions for each individual Administrator, and demote employees to Regular. Demotion revokes every assigned permission; later promotion does not restore prior grants.
- Give Owners all business-management permissions implicitly. Super Administrators inherit all Owner permissions, including future business permissions, and additionally manage Owner privileges, system settings, and integrations.
- Add persistent, append-only audit records for role and permission changes and an Owner/Super Administrator audit-log view.
- Migration 003 preserves existing data, leaves existing Administrators as Administrators with no assigned permissions, and creates the permission catalog and audit structures. A separate trusted operator command promotes an explicitly selected existing Regular or Administrator account to Super Administrator; multiple Super Administrators have identical Level 5 privileges.
- Preserve the existing `bluemustangjosh` Super Administrator and verify every additional promotion target with exact interactive username confirmation. Roll out with the API stopped, a verified SQLite backup, migration 003, trusted Super Administrator provisioning, and restricted-mode access verification before reopening public traffic.
- The Store Owner registers through normal public registration as a Regular account; the Super Administrator then promotes that account to Owner. Public registration never accepts or assigns Owner status.
- Retain audit logs indefinitely during development; revisit retention and archival requirements before production. Distinguish trusted operator events from authenticated website actions and never attribute an operator action to a website account.
- Catalog future inventory, pricing, customer, order/preorder, and financial permissions, but do not implement those business operations in this milestone.

### Stage Two, Milestone 3 — Inventory Management and Player Pricing

- Protected inventory dashboard with name/SKU search; category, availability, low-stock, and product-status filters; and inventory summary statistics. Only `inventory.view` employees, Owners, and Super Administrators can use it or see exact quantities.
- Preserve existing product IDs and catalog values. Add uniquely normalized, case-insensitive SKUs, optional Player prices, configurable low-stock thresholds (default 5), and Draft/Active/Archived statuses. Store and send prices as nonnegative integer cents, but accept and display dollar amounts in the inventory form; convert decimal strings to cents without floating-point arithmetic and reject negative, invalid, or over-two-decimal amounts. Keep Player pricing optional and use the Regular price as its fallback. Keep low-stock thresholds and inventory quantities as nonnegative whole numbers.
- Product creation, editing, archival, restoration, and publication are permission-checked server operations. Archive instead of permanently deleting products so catalog and audit history keep stable references.
- New products start in Draft with zero inventory. Archived products restore to Draft for review; publication is a separate action. Active products may have zero inventory and display as out of stock. Archiving changes status and modification time only, preserving product information, prices, quantities, and historical references.
- Regular customers and visitors receive Regular prices. Players receive the configured Player price or fall back to Regular. API projections never expose both prices; Player prices are not returned to Regular customers, visitors, or employees lacking the Player-pricing permission.
- Positive and negative stock changes use a dedicated adjustment operation with a required reason. The change, immutable history row, and audit event commit atomically; reject a resulting negative quantity.
- Support controlled product images while preserving existing image URLs. Uploads require server-side size/type/content validation and persistent server-controlled storage. Do not add a dependency without approval; use the approved image decoder/re-encoder and existing protected upload route.
- Migration 004 preserves all current products, categories, accounts, permissions, sessions, and audit events, and creates the new inventory and image metadata structures without fabricated history.

### Stage Two, Milestone 4 — Shopping Cart and Payment-Free Checkout (approved)

- Add-to-cart controls appear on public catalog cards and product details; an accessible cart link in shared navigation displays the total quantity.
- Guests may maintain a cart in browser storage. Store only product IDs and requested whole-number quantities, use separate guest and per-account storage keys, and merge the guest cart into the authenticated account's cart at login. Never load one account's cart for another account.
- Cart and checkout quotes are recalculated by the server from current Active products, inventory, and the authenticated account's current database role. Resolve Player price with the existing Regular-price fallback. The browser submits only product IDs and quantities; it never supplies authoritative prices, roles, discounts, or totals.
- Validate requested quantities against current stock without returning exact inventory quantities. Reject invalid quantities, unavailable products, and quantities that exceed stock. Adding or editing a cart never reserves or decrements inventory.
- `/cart` displays current product details, effective unit prices, line totals, subtotal, and clear recovery actions for changed prices or unavailable/over-stocked lines. `/checkout` requires authentication and revalidates the cart before showing customer contact information and in-store pickup.
- Display tax as not configured and the final total as pending approved tax rules. Do not invent a tax rate or present a misleading payable total.
- Provide a payment-provider placeholder only. Do not collect card data, create orders, reserve stock, charge money, or report a successful payment in this milestone.
- Before a future payment milestone, design confirmed-order processing to atomically reserve/check stock before payment authorization, enforce unique checkout/idempotency and provider-event identifiers, and record each inventory deduction exactly once in the same transaction as the order transition. Duplicate callbacks must return the original result; failed/expired checkouts must release any reservation under an explicit lifecycle policy.

### Stage Two, Milestone 5 — Customer Purchase Restrictions and Preorder Allocations (approved)

- Add a Purchase Restrictions and Preorder Settings section to the existing inventory product form. Independently enable Regular and Player maximum units; disabled role limits are unlimited. Select a single period: per release, lifetime per product, daily, weekly, or monthly. Use store timezone America/Chicago for calendar boundaries; weeks run Monday through Sunday. Hide irrelevant controls while disabled.
- Configure preorders, optionally restricted to Players, release date, planned total allocation, and preorder allocation. Display an accessible visual allocation bar; release-day allocation is calculated as planned total minus preorder allocation. Reject negative/non-integer values or preorder allocation greater than total. Keep planned/incoming amounts separate from physical stock and never reveal exact quantities publicly.
- Show a Preorder action and release date for eligible upcoming Active products. Explain Player-only eligibility to Regular customers. Require sign-in for restricted quote/checkouts; validate eligibility and limits using current backend identity/role. Keep the existing effective-price behavior and cart recovery messages. No option to request release-day inventory before release or consume another purchase type's allocation.
- A product's stable database ID is its release identity for per-release limits. Count all committed preorder and release-day purchases for that account/product, including preorders committed before the release date and purchases after it. Changing the release date must not reset or reclassify accumulated quantities. Lifetime is all time. Daily, Monday-to-Sunday weekly, and monthly periods use America/Chicago local calendar boundaries converted to UTC as half-open intervals, including daylight-saving transitions. Membership changes do not reset history: the current role selects the Regular or Player limit bucket, while committed purchases remain attributed to the stable account ID.
- Authorized product creation and editing both support Regular/Player limit and preorder configuration. Apply the corresponding `preorders.limits.set` and `preorders.allocations.manage` permissions to the same fields on both paths, reject unsupported or unauthorized fields, and audit initial non-default configuration and subsequent changes.
- Cart and checkout quote validation checks current eligibility, known committed fictional/order ledger history, physical availability for release-day sales, and configured preorder allocation/capacity. Quotes do not write purchase rows, make reservations, decrement stock, or guarantee concurrent availability. Actual cumulative purchase enforcement under concurrent checkouts requires future transactional order/payment integration that atomically records the confirmed purchase and rechecks limits, stock, and allocations. Clearly distinguish a quote-time rejection from an accepted/paid order.
- Migration 005 adds product configuration with existing products defaulting to both role limits disabled and preorders disabled, plus an empty committed purchase ledger for future confirmed-order integration. No existing orders are fabricated. It is already applied in the local development database examined on 2026-12-09; preserve it and use migration 006 or later for corrections. Automated tests may seed isolated fictional committed purchases only; do not import or seed real customer history.
- Do not release unused preorder allocations automatically. Until a separately documented and authorized policy exists, unused allocation remains unavailable to release-day sales. Do not create orders/payments or integrate a payment service. Future online preorders must be paid in full online; unpaid in-store holds are prohibited. Future confirmed-order transaction logic must implement atomic limit/stock rechecks, concurrent enforcement, idempotent payment confirmation, and explicit pending reservation/expiry/cancellation/refund lifecycle before treating quotes as enforceable purchases.

### Later Stage Two milestones — outside Milestone 5

- Customer order history and administrator order fulfillment.
- Payment-provider evaluation, live payments, order creation/fulfillment, and refunds. Live payments require explicit owner approval.

## Pages

- **Home (`/`):** Introduces SAPOS Bag Of Holding and links visitors to the product catalog.
- **Product catalog (`/products`):** Displays product names, optional images, prices, and availability without exposing exact inventory quantities. Includes search by product name and filtering by category. Out-of-stock products remain visible and are clearly marked unavailable.
- **Product details (`/products/:id`):** Displays an Active product's public information: name, description, category, effective customer price, inventory-based availability, and optional image when available. Available products can be added to the cart at a selected quantity. Exact inventory quantity is never public; Milestone 3 protected inventory views require the matching permission or Owner/Super Administrator authority. A missing or non-Active product produces a clear not-found state.
- **Shopping cart (`/cart`, Milestone 4):** Shows current server-quoted product images, names, effective unit prices, quantities, line totals, and subtotal. Customers can change quantities or remove lines, continue shopping, or proceed to checkout. Guests retain their cart across refreshes; at login it merges into a cart scoped to that account. An empty cart has a helpful state.
- **Checkout (`/checkout`, Milestone 4):** Requires an authenticated session and a fresh server-side price/availability quote. Shows the authenticated customer's contact information, in-store pickup, subtotal, tax-not-configured status, and a final-total-pending state. The payment section explains that payment is not available yet; no card data, order, reservation, or payment is created.
- **Registration (`/register`, Milestone 1):** Collects username, first name, last name, email, and password. Always creates a Regular account, then navigates to `/login`; registration does not authenticate the account.
- **Login (`/login`, Milestone 1; retained in Milestone 2):** Authenticates with username and password only; email is not a login identifier. All account roles use the same login page; route access remains server-authorized.
- **Account (`/account`, Milestone 1):** Shows and edits only the authenticated customer's own profile. Existing accounts with incomplete legacy profiles may log in and reach this page to complete them. Current-password verification is required for username, email, and password changes, but not name changes.
- **Account role management (`/admin/accounts`, Milestone 1):** Administrator-only controls to promote Regular customers to Player and demote Players to Regular. It does not expose password hashes or unnecessary private profile data.
- **Employee management (`/admin/employees`, Milestone 2):** Available to Owners and Super Administrators for onboarding and employee management. Authorized customer-account searches may match username, first name, last name, or email; Administrators require `customers.accounts.view` and are limited to Regular/Player customer records, while only Owners/Super Administrators can search accounts for employee onboarding. Return only necessary identity/role information. Owners/Super Administrators can promote Regular or Player customers to Administrators, demote employees to Regular, and select an individual Administrator to configure the Yes/No permission list. Promotion replaces the Player role; demotion always produces Regular and never restores Player status. A newly promoted or re-promoted employee starts with all permissions set to No.
- **Owner management (`/admin/owners`, Milestone 2):** Available only to Super Administrators. Search existing non-Super-Administrator accounts, promote an account to Owner, or revoke Owner status by demoting that account to Regular. Revocation does not restore any former role. No website page or endpoint can modify Super Administrator privileges.
- **Administrative audit log (`/admin/audit-logs`, Milestone 2):** Available only to Owners and Super Administrators. Displays a safe, read-only record of role and permission changes and other approved privileged actions. Website actions identify the authenticated user; trusted operator actions are separately labeled and have no website-user attribution.
- **Inventory dashboard (`/admin`, Milestone 3):** Protected product list with name/SKU search; category, availability, low-stock, and Draft/Active/Archived filters; and summary statistics. An Administrator requires `inventory.view`; Owners and Super Administrators inherit access. Exact quantities appear only to authorized staff. Regular prices appear to authorized inventory staff; Player prices appear only to Owners/Super Administrators or an employee with `pricing.player.change`.
- **Product form (Milestone 3, within the dashboard):** Creates Draft products and edits product metadata, SKU, category, images, prices, status, and low-stock threshold, subject to individual field permissions. Stock quantity is never edited in this form; it changes only through the reasoned adjustment operation.
- **Inventory adjustment (Milestone 3):** Dedicated positive/negative quantity adjustment action with a required reason and a transactionally recorded history. The employee requires both `inventory.quantities.adjust` and `inventory.view`.

Every page or data operation provides appropriate loading, empty, success, and error feedback. Render user-provided text as text, not executable markup.

## Use cases

- **U1.** As a public visitor, I want to view the homepage and product catalog so that I can learn about the shop and browse its merchandise without an account.
- **U2.** As a public visitor, I want to search products by name and filter by category so that I can find merchandise relevant to my interests.
- **U3.** As a public visitor, I want to view complete product details and see when an item is out of stock so that I can understand what the shop offers and whether it is available.
- **U4.** As an administrator, I want to securely log in and log out so that inventory management is available only to authorized administrators.
- **U5.** As an employee with `inventory.view`, I want to search and filter the inventory dashboard and review its summary so that I can find products and monitor stock without exposing quantities to unauthorized users.
- **U6.** As an employee with `inventory.products.add`, I want to create a Draft product so that new catalog information can be prepared without granting me price-setting or stock-adjustment authority.
- **U7.** As an employee with the matching field permissions, I want to edit product information, prices, and category assignments, publish or restore eligible products, and adjust stock through a separate reasoned operation so that catalog and inventory changes remain controlled and traceable.
- **U8.** As an employee with `inventory.products.delete`, I want to archive a product, and as an employee with `inventory.products.edit`, restore it when appropriate, so that obsolete products leave the storefront while historical references remain intact.
- **U9.** As a visitor, I want to register with my personal and login information so that I can manage my customer account.
- **U10.** As a customer, I want to securely log in, log out, and view/edit my own profile so that I can manage my account privately.
- **U11.** As an administrator, I want to promote Regular customers to Player or revoke Player status so that player benefits are granted only to eligible accounts.
- **U12.** As an Owner or Super Administrator, I want to promote an existing customer to Administrator and configure that employee's individual permissions so that employees receive only the access they need.
- **U13.** As an Owner or Super Administrator, I want to review an immutable administrative audit log so that privileged changes are accountable.
- **U14.** As an employee with the matching inventory permission, I want to upload a product image from my device so that the image is stored safely and shown with its product.
- **U15.** As a visitor or customer, I want to add available products to a persistent cart and adjust or remove quantities so that I can prepare a purchase without reserving inventory.
- **U16.** As an authenticated customer, I want to review current prices and availability and choose in-store pickup at checkout so that I can prepare an order without entering payment information.

## Features and acceptance criteria

F1 is existing Stage One behavior and must remain working. F2 is Stage Two, Milestone 1; F7 is Stage Two, Milestone 2; F3–F5 and F8–F10 define Stage Two, Milestone 3. F6 applies to all milestones.

F11 adds device-based inventory image uploads in Stage Two, Milestone 3. Inventory forms accept/display prices in dollars while the API and database continue to use integer cents. F13 adds guest/customer carts and payment-free checkout preparation in Stage Two, Milestone 4.

### F1. Public storefront and catalog — U1, U2, U3

- The homepage identifies SAPOS Bag Of Holding, uses the approved store logo and storefront palette, and provides a responsive four-slide hero carousel with catalog links, manual controls, six-second automatic rotation, pause-on-hover/focus, reduced-motion support, descriptive image alternatives, and a failed-image fallback.
- The homepage displays the five specified category labels in order, linking only to existing matching catalog filters and keeping unmatched labels informational; it also displays up to four products from the public catalog API, store/community information, a registration link, and official contact details including a directions link. It does not invent product data, hours, or social accounts.
- Shared navigation retains existing authentication, role-based links, and permission-aware controls. The footer has branding, shop categories, authentication-aware quick links, and official contact information.
- A visitor who is not logged in can open the catalog and product detail pages.
- Catalog entries display the product name and price, an image when present, and a clear in-stock or unavailable indication based on quantity.
- Search matches product names; category filtering restricts results to the selected category. Search and category filter can be used together.
- The catalog displays a useful empty state when there are no products or no products match the current search/filter.
- Product details display all public product fields, including description, category, price, inventory-based availability, and optional image; exact inventory quantities are excluded from public API responses. An unknown product displays a not-found message.

### F2. Account management and authentication (Stage Two, Milestone 1) — U4, U9, U10

- `GET /api/auth/csrf` provides a session-bound CSRF token. `GET /api/auth/me` returns the safe current-account projection or `null`.
- `POST /api/auth/register` requires username, first name, last name, email, and password; it can create only a Regular account and does not authenticate it. The client navigates to `/login` after successful registration. `POST /api/auth/login` authenticates by username and password only; email is not accepted as a login identifier. `POST /api/auth/logout` destroys the server-side session.
- `GET /api/account` and `PATCH /api/account` read/update only the authenticated user's own profile. `PATCH /api/account/password` changes that user's password after current-password verification.
- `GET /api/admin/accounts` and `PATCH /api/admin/accounts/:id/role` require Administrator permission. These endpoints may promote Regular accounts to Player or demote Player accounts to Regular only; they cannot create, grant, or revoke Administrator privileges.
- Administrator accounts are created only by a trusted server-side operator process; there is no public administrator-registration endpoint.
- Usernames must be 3–30 ASCII letters, numbers, underscores, or periods. Trim and normalize consistently for case-insensitive uniqueness and username login. First and last names must be nonempty after trimming and no longer than 80 characters each. Email must be valid, trimmed, no longer than 254 characters, and normalized consistently for case-insensitive uniqueness. Passwords must contain 15–128 characters; allow spaces and special characters without composition rules, and never trim or silently truncate them.
- Registration rejects submitted `role` or `admin` properties; only the trusted operator process can provision an Administrator. Role-management accepts only Regular-to-Player promotion and Player-to-Regular demotion; no website endpoint can grant, revoke, or modify Administrator privileges.
- Enforce canonical username/email uniqueness in SQLite as well as application validation. Reject missing or invalid fields and invalid current passwords with 422 errors; return 409 for duplicate identifiers without disclosing which identifier matched an existing account.
- Return the same generic 401 response for an unknown username and an incorrect password. Resolve roles from the database on every authenticated request. Invalidate affected sessions after password or role changes so stale privileges cannot be reused.
- Use a persistent SQLite-backed Express Session store with a 60-minute inactivity timeout and 24-hour absolute lifetime. Regenerate the session and its CSRF token after successful authentication; destroy the session at logout. Use HttpOnly, SameSite cookies and Secure cookies in production, an externally supplied session secret with no fallback, restricted credentialed CORS, session-bound CSRF tokens, and origin checks for state-changing requests.
- Limit failed logins to five per normalized username/IP pair in 15 minutes. Also limit all login attempts to 50 per IP in 15 minutes across usernames. Limit registration to five attempts per IP per hour. Process-local rate limiting is approved for single-instance development only; multi-instance production requires shared rate-limit storage or edge enforcement.
- Require an authenticated session for profile access and updates. Only return the current user's safe profile; never return password hashes, session identifiers, or another customer's private profile.
- Return 401 when authentication is required but absent and 403 when the authenticated role is insufficient. The API—not client route guards—enforces permissions.
- Login, registration, logout, profile, and role-management actions provide loading and clear success/error feedback without exposing credentials or other sensitive data.

### F3. Inventory dashboard (Stage Two, Milestone 3) — U5

- An Administrator with `inventory.view`, an Owner, or a Super Administrator can view products and exact quantities. Other accounts cannot access dashboard data or exact quantities.
- Search matches product name and SKU. Category, in-stock/out-of-stock availability, low-stock, and Draft/Active/Archived filters can be combined. Low stock means quantity is less than or equal to that product's configured threshold; zero stock is included.
- Summary statistics include product/status counts and stock summaries; every value derived from exact quantity is protected by `inventory.view`.
- The dashboard provides clear loading, empty, and error states and links to permitted create, edit, archive, restore, publish, and adjustment actions.
- Product lists and details return only fields the current employee is authorized to see. `pricing.player.change` is required to receive Player-price data; public and regular-customer projections omit it.

### F4. Product lifecycle, fields, and pricing (Stage Two, Milestone 3) — U6, U7

- `inventory.products.add` creates only Draft products with zero inventory. Each price field may be submitted only with its matching pricing permission; otherwise it must be omitted, and unauthorized attempts to submit it are rejected. Regular price may be NULL while Draft or Archived, Player price is optional, and stock cannot be set through creation.
- `inventory.products.edit` permits product metadata edits, authorizes restoration from Archived to Draft, and authorizes publication from Draft to Active. Price-only changes require the matching pricing permission and do not require the general product-edit permission; mixed requests require permission for every changed field. Regular and Player price changes independently require `pricing.regular.change` and `pricing.player.change`. Assigning an existing category during creation requires `inventory.products.add`; changing a product's category and managing the category catalog require `inventory.categories.manage`. Quantity is never writable through create/edit requests.
- Publication requires `inventory.products.edit` and validation of all required product information, including a nonnegative integer-cent Regular price; a zero-cent price is valid. Restoration returns the Archived record to Draft for review and does not publish it. Owners and Super Administrators inherit all inventory permissions.
- Products have a unique SKU, name, category, description, optional image, Regular price in integer cents, optional Player price in integer cents, nonnegative integer stock, low-stock threshold defaulting to 5 and configurable per product, Draft/Active/Archived status, and creation/modification timestamps. Normalize SKUs by trimming, Unicode NFKC normalization, and uppercasing; accept 1–64 ASCII letters, digits, periods, underscores, or hyphens, beginning with a letter or digit. Enforce case-insensitive uniqueness in SQLite.
- Categories support multiple trading card games as well as sealed products, individual cards, accessories, and other merchandise; do not hard-code the catalog to one game. Category catalog management requires `inventory.categories.manage`.
- Validate every field on the server and in the database. Reject negative prices, non-integer or negative quantities/thresholds, missing required Active-product fields, duplicate SKUs, and unauthorized fields without changing stored data.
- Availability is derived from stock: positive is in stock, zero is unavailable. Public catalog/detail endpoints return Active products only and never return exact quantity.
- Visitors and Regular customers receive Regular prices. A Player receives the configured Player price or falls back to Regular. Return only the effective customer price, never both values; do not disclose Player prices to non-Players or employees lacking the applicable authorization.

### F5. Archive and restore products (Stage Two, Milestone 3) — U8

- `inventory.products.delete` authorizes archiving; it never authorizes physical deletion. Archiving changes status and modification timestamp while preserving the product ID, all other product information, prices, quantity, category association, adjustment history, and audit references.
- `inventory.products.edit` authorizes restoration and publication. Restoration returns an Archived product to Draft without changing its existing information, prices, quantity, or references; a separate publication action returns an eligible Draft product to Active only after required-field validation. Confirm status changes before sending the request.
- Product edits, price changes, image uploads, quantity adjustments, and status transitions use their separate API operations. Status requests carry no product fields; require the user to save or cancel an open edit form for that product before changing its status.
- Failed or unauthorized status changes leave the product and audit history unchanged. Products referenced by inventory history or audit events cannot be physically deleted.

### F8. Inventory adjustments (Stage Two, Milestone 3) — U7

- A dedicated adjustment operation requires `inventory.quantities.adjust` and `inventory.view` for employees. Accept a nonzero signed whole-number delta and a required, nonblank reason.
- Provide read-only adjustment history to employees with `inventory.view`. Record previous quantity, delta, resulting quantity, reason, acting account, and UTC timestamp. Reject adjustments resulting in negative stock. The product update, adjustment-history row, and audit event succeed or roll back together.

### F9. Player pricing (Stage Two, Milestone 3)

- `pricing.regular.change` and `pricing.player.change` are separate permissions and are checked independently for every write, including product creation.
- A Player receives Player price only when configured; otherwise use Regular price. A visitor, Regular customer, or employee without Player-pricing authorization never receives the Player price field. Responses expose only the price applicable to the authenticated customer.

### F10. Product images (Stage Two, Milestone 3)

- Preserve existing image URL values, but display a placeholder when the URL is not HTTPS or its hostname is not on `PRODUCT_IMAGE_ALLOWED_HOSTS` (initially empty). Never fetch submitted URLs from the server.
- Proposed decoder: `sharp`, pending dependency approval. The inspected Node v24.18.0 / Windows x64 environment meets Sharp's Node-API v9 requirement (Node >=20.9.0); project floor is Node >=22.12.0. Official Sharp documentation lists Windows x64/ARM64 prebuilt binaries. Ensure npm optional dependencies are enabled; npm 10.9.8 is present locally. A source build needs C++17, `node-addon-api` >=7, `node-gyp` >=9, and its platform toolchain. Verify production target platform and lockfile behavior before installation. See [Sharp installation requirements](https://sharp.pixelplumbing.com/install/) and [input limits](https://sharp.pixelplumbing.com/api-constructor/).
- Limit uploads to 5 MiB while streaming to a temporary file. Accept static JPEG, PNG, and WebP only; reject SVG, HTML, animations/multipage images, false MIME/signature combinations, and unsupported formats. Apply a 20-megapixel decoded-image limit, fully decode/re-encode, strip metadata, and use generated opaque storage keys, never client filenames.
- Store images in configurable persistent `PRODUCT_IMAGE_DIR` outside the public directory and Git repository; disable uploads if unset or invalid. Serve images only through controlled application routes; public reads may access images only for Active products, while Draft/Archived image reads require staff authorization. Include the image directory in a coordinated backup/restore set with SQLite, and verify database storage keys against image files after restoration.
- Adding an image during product creation requires `inventory.products.add`; replacing/removing it later requires `inventory.products.edit`. Price and quantity permissions remain independently enforced.

### Open decisions before implementation

- Approve `sharp` as a new dependency before adding/installing it; no installation has occurred. The current environment is compatible, but production OS/architecture and lockfile policy still need verification.
- Configure `PRODUCT_IMAGE_DIR` to a persistent path outside the repository and public directory, define coordinated backup/restore operations and retention for that directory, and keep uploads disabled if configuration is missing.
- The external image hostname allowlist is intentionally empty initially. Approve hosts only as needed; unsafe legacy values remain in SQLite but render a placeholder.

### F6. Safe handling and feedback — all use cases

- User-provided product text is rendered safely as text and cannot execute markup or scripts.
- Exact inventory quantities are returned only by operations authorized with `inventory.view` or Owner/Super Administrator authority; public views receive availability derived from quantity, not the quantity itself.
- Public and Regular-customer responses never disclose Player prices. All product mutation routes enforce each affected field's permission in the same protected write transaction as its audit event.
- Account endpoints expose only the authenticated user's safe fields. Password hashes, session contents/identifiers, and other customers' private information are never exposed. Customer role-management responses include only fields needed for the action; employee-management responses expose only the minimum identity, role, and assigned permission data.
- All state-changing authenticated requests require valid CSRF protection. Server-side authorization/validation and database constraints reject unauthorized changes and invalid account/product data.
- Applicable pages and actions show loading, empty, success, and error states; errors do not appear as successful operations.
- Automated tests accept username lengths 3 and 30 and reject 2, 31, or non-ASCII/disallowed characters; accept names of 80 and reject 81; accept email length 254 and reject 255; accept password lengths 15 and 128 and reject 14 and 129. Test case-insensitive uniqueness, password whitespace preservation, role/admin property rejection, registration redirect to login without authenticating the new account, generic login failures, current-password rules, unauthorized access, migration preservation/collision rollback, CSRF and token rotation, session persistence/60-minute inactivity expiry/24-hour absolute expiry/invalidation/cleanup, exact rate limits, privacy boundaries, and error conditions for every new feature or behavioral change. For Milestone 3, also test SKU normalization/case-insensitive uniqueness; exact dollar-string-to-cent conversion, optional Player prices, invalid/over-precision prices, and nonnegative whole-number thresholds; field-level permissions through create/edit payloads; zero-stock Draft creation; publication validation; archival data preservation and restoration to Draft; Active zero-stock visibility; Regular/Player pricing privacy; unauthorized Player-price projections; image selection, preview, replacement/removal, save-integrated upload, failure/retry behavior, image size/signature/format/animation/pixel-limit failures; unpublished-image access control; storage-path isolation and backup/restore consistency; adjustment validation and transactionality; audit behavior; and Migration 004 preservation/rollback. Retain all 20 existing automated tests and Stage One regressions.

### F7. Management hierarchy and individual employee permissions (Stage Two, Milestone 2) — U12, U13

- The database role constraint supports Regular (`regular`), Player (`player`), Administrator (`administrator`), Owner (`owner`), and Super Administrator (`super_admin`). Public registration remains Regular-only. Existing Stage One and Milestone 1 authentication, sessions, profile management, security controls, and storefront behavior remain working.
- Authorized customer searches can match username, first name, last name, or email through `GET /api/admin/accounts?search=...`. An Administrator needs `customers.accounts.view` and may search only Regular/Player customer accounts. Owners and Super Administrators may also search the broader account set for employee onboarding. Role and permission restrictions apply server-side; return only necessary identity/role fields, never password hashes, canonical keys, session information, or unrelated customer details.
- Owners and Super Administrators can promote an existing Regular or Player account to Administrator and demote an Administrator to Regular using `PATCH /api/admin/accounts/:id/role`. Promotion replaces the source role; demotion always produces Regular. They cannot alter a Super Administrator. Only Super Administrators may promote an account to Owner or revoke Owner status; revocation demotes the account to Regular and never restores a former role. No website endpoint can grant, revoke, or modify `super_admin`.
- `GET /api/admin/employees` returns the minimum employee list needed for management. Individual permissions are configured through the Owner/Super-Administrator-only `GET /api/admin/permissions`, `GET /api/admin/employees/:id/permissions`, and `PUT /api/admin/employees/:id/permissions` endpoints. The UI presents Yes/No choices per employee. An Administrator's Yes permissions are stored per account; No is represented by no grant row. The same Administrator role does not imply the same permission set. Employees cannot change their own permission set or another employee's set.
- Super Administrator Owner management uses `GET /api/super-admin/accounts?search=...` and `PATCH /api/super-admin/owners/:id/role`. These endpoints return only the minimum identity/role information required and never accept a Super Administrator role change.
- The permission catalog defines the following business permissions for current and future features. Their presence in the catalog does not implement the associated business operation:
  - **Inventory:** View inventory; add products; edit product information; archive products with the existing delete permission; adjust inventory quantities; manage categories.
  - **Pricing:** Change Regular prices; change Player prices.
  - **Customer management:** View customer accounts; promote Regular customers to Players; demote Players to Regular customers.
  - **Orders and preorders:** View orders; manage preorder allocations; set preorder purchase limits; process customer pickups; cancel orders.
  - **Financial management:** View sales reports; view transactions; issue refunds.
- An Administrator receives a business permission only when it is explicitly assigned to that account. The customer-management permissions `customers.players.promote` and `customers.players.demote` gate Player status changes by Administrators. Owners implicitly receive all business permissions, including those added later; Super Administrators inherit all Owner permissions. Super-Administrator-only capabilities are managing Owner privileges, system settings, and application integrations. Neither Owners nor Administrators can restrict or modify a Super Administrator.
- Employee demotion removes all assigned permission rows in the same transaction as the role change. A later promotion creates a zero-grant employee; historical audit events are not used to restore grants. Permission revocations apply on the next request authorization check, including requests using existing authenticated sessions. Protected mutations recheck authorization in the same database transaction as the mutation wherever applicable.
- `GET /api/admin/audit-logs` is available only to Owners and Super Administrators. Audit events record role/permission changes and approved privileged operations, with actor, target, UTC timestamp, action, and redacted before/after values. Website events identify the authenticated actor; operator events use a distinct operator actor type and must not be attributed to a website account. Audit data excludes passwords, session secrets, payment credentials, and unnecessary personal data. There are no website operations to update or delete audit entries. Retain the logs indefinitely during development and revisit production retention/archival before launch.
- Trusted Super Administrator provisioning accepts an explicit existing account username and promotes only Regular or Administrator accounts. Require an explicit `DB_FILE`, interactive confirmation by retyping the exact username, a role/session-version update, and a redacted operator audit event. Preserve account ID, password, and profile; multiple Super Administrators hold identical Level 5 privileges. Preserve the existing `bluemustangjosh` Super Administrator. Trusted recovery must accept any named existing `super_admin`, update the Argon2id password hash, increment `session_version` to invalidate sessions, and audit without recording credentials. No website endpoint may grant/change the Super Administrator role; Owners and employees cannot modify Super Administrator privileges.
- Rollout order: stop the API and all database writers; create and verify a consistent SQLite backup; record and verify every intended account identity and preserve the existing `bluemustangjosh` Super Administrator; apply migration 003; use the trusted operator process to promote any additional designated developer accounts; start only in restricted/maintenance mode and verify each Super Administrator's login and equal privileges before reopening public traffic. Keep public access closed and restore the verified backup through the approved recovery process if migration or verification fails. Once public registration is available, the Store Owner registers as Regular and a Super Administrator promotes that account to Owner.
- Tests cover all five roles and authority boundaries; equal Level 5 permissions for multiple Super Administrators; promotion of existing Regular and Administrator accounts; preservation of IDs, password hashes, and profile fields; promotion confirmation, explicit database selection, audit events, and session invalidation; rejection of unsupported roles and website escalation attempts; Super Administrator inheritance of every current and future Owner application permission; differing permissions between two employees attempting the same operation; customer search fields and role/permission restrictions; employee promotion, demotion, and no-default/no-restored grants; permission revocation on subsequent requests using existing sessions; role-change session invalidation; self/peer permission-change rejection; trusted recovery of every named Super Administrator; distinct website/operator audit attribution; Owner changes by Super Administrators only; protection of Super Administrator privileges from Owners/employees; audit authorization, atomicity, and immutability; migration preservation/rollback; and all existing automated tests plus Stage One regressions.

### F11. Inventory image uploads (Stage Two, Milestone 3) — U14

- Let an authorized inventory employee choose a JPEG, PNG, or WebP image from their device in the product form. Upload raw image bytes to a dedicated authenticated API route; do not use multipart form data.
- Store files in the absolute, environment-specific `PRODUCT_IMAGE_DIR`, outside the public directory and Git repository. Local development uses a sibling `product_images` directory outside the repository; production config points to the server's persistent `product_images` folder on its virtual drive. Keep uploads unavailable if the directory is missing, relative, or inside the repository.
- Use the approved Sharp decoder to verify file signatures and decoded formats, accept only static JPEG/PNG/WebP, enforce the 5 MiB streamed upload and 20-megapixel decoded-image limits, fully decode/re-encode images, reject animated/multipage input, and strip metadata.
- Generate an opaque random storage key; store that key, validated MIME type, and output byte size in the existing product image columns. Never store a client filename or filesystem path in SQLite. Resolve keys only beneath the configured image directory, with no directory listing or path traversal.
- Recheck `inventory.products.add` for an image uploaded as part of creating a product and `inventory.products.edit` for replacing or removing an existing image. Recheck authorization in the same transaction that updates product image metadata and writes the product audit event. Stage and validate a replacement before committing; remove staged files after failures and remove replaced files only after commit.
- Serve images through a controlled route with fixed content type and `X-Content-Type-Options: nosniff`. Public users may view images for Active products. Draft and Archived product images require authenticated staff with `inventory.view`.
- Display uploaded images in the inventory dashboard and in public catalog/detail views for Active products. Show a placeholder when no valid image is available and provide clear upload/validation failure feedback.
- Use one keyboard-accessible, responsive image selection area that supports browsing and drag-and-drop, previews a selected file immediately, and offers explicit Replace Image and Remove Image actions. Upload or remove an image when the product form is saved; keep an existing image unless the user chooses a replacement or removal. Show saving/uploading, success, and failure states, prevent duplicate submissions, and safely retain the product and pending image for retry if product creation succeeds but its upload fails. Keep the approved HTTPS URL option collapsed by default under “Use an external image URL instead.”
- Reuse migration 004's `image_storage_key`, `image_mime_type`, and `image_size_bytes` fields; this feature does not require another schema migration. Back up the configured image directory and SQLite database together and verify storage-key references during restore.

### F12. Responsive mobile navigation

- On mobile-sized screens, collapse the shared page navigation behind a three-line menu button. Pressing the button expands or collapses the navigation links.
- Give the button an accessible name and expose its expanded state and controlled navigation region to assistive technology. Support keyboard activation and close the expanded menu with Escape or after a navigation link is selected.
- Keep the navigation links visible on larger screens and preserve the existing authentication, role, and permission rules for which links appear.

### F13. Shopping cart and payment-free checkout (Stage Two, Milestone 4) — U15, U16

- Keep an accessible shopping-cart link on every public storefront page, including the responsive mobile menu, with a live badge for total cart quantity.
- Add product controls to catalog cards and product details. Let customers choose positive whole-number quantities, show the current effective Regular or Player price, and disable purchasing when a product is unavailable. Do not expose exact inventory.
- Persist guest cart lines across refreshes. Scope authenticated cart storage by account ID, merge guest lines into that account at login, and never transfer one authenticated account's cart to another. Store only product IDs and quantities in browser storage.
- `POST /api/cart/quote` and `POST /api/checkout/quote` accept product IDs and quantities only. Validate request shape, product status, stock, and effective price from the live database on each request; use the current authenticated database role and the existing Player-price fallback. Return only customer-safe product projections and availability outcomes, never exact stock, alternate prices, or trusted client totals. The checkout quote endpoint requires authentication, origin validation, and CSRF validation.
- Re-quote after cart changes and before checkout. Keep invalid/unavailable cart lines recoverable with clear messages and remove/reduce actions; do not silently discard them. Price changes must be reflected in the latest quote. Reject quantities beyond current stock without revealing the stock count.
- Cart operations do not change inventory or create reservations. The cart and checkout quote routes are read-only and do not create orders.
- Support in-store pickup only. Show current subtotal, tax as not configured, and final total as pending the approval/configuration of tax rules. Do not make up a tax rate or imply that payment can be completed.
- Provide a clear future-payment placeholder. Never collect raw card data, create falsely paid orders, or call payment services in this milestone. Future confirmed-order handling must use atomic inventory checks/reservations, unique checkout and provider-event idempotency keys, and one transactional inventory-deduction record per order line to prevent overselling and duplicate deductions.

## Out of scope

- Inventory management and Player pricing during Milestones 1 and 2
- Payment processing and refunds during Milestone 3
- Preorder order creation/fulfillment, payment, and financial operations remain outside Milestone 5; purchase limits and allocation configuration/quote validation are implemented, but do not create orders or make payments
- Payment processing, order creation/fulfillment, and refunds until a later explicitly approved milestone
- Refund approval/dual-control policy is deferred for owner decision at the payment milestone
- Tournament scheduling
- External marketplace integrations

Password recovery and email verification are deferred until a later milestone and must be addressed before production launch. Shopping carts and payment-free in-store-pickup checkout preparation are approved for Milestone 4; purchase restriction/preorder settings and quote validation are approved for Milestone 5. Neither milestone enables payment or order fulfillment.

## Development environment

- Once per checkout, from `server\`, create the local file only if it is missing, then generate a persistent secret in-place without displaying it:

  ```powershell
  if (!(Test-Path .env)) { Copy-Item .env.example .env }
  node -e "const fs=require('node:fs');const crypto=require('node:crypto');const p='.env';const s=fs.readFileSync(p,'utf8');const placeholder='replace-with-a-random-secret';if(!s.includes(placeholder))throw Error('The session-secret placeholder is missing; refusing to rewrite .env.');fs.writeFileSync(p,s.replace(placeholder,crypto.randomBytes(32).toString('hex')),{encoding:'utf8'});"
  ```

- From `client\`, create the local file only if it is missing:

  ```powershell
  if (!(Test-Path .env)) { Copy-Item .env.example .env }
  ```

- Keep both actual `.env` files private and out of Git. Start the API in `server\` with `npm run dev` (port 3000) and the client in `client\` with `npm run dev` (port 8080), in separate processes. The server's `DB_FILE=./catalog.sqlite` is resolved from the `server\` working directory and points to the existing local database; Vite loads `VITE_API_URL` from `client\.env`. Node and Vite allow externally supplied process environment values to override file values for deployment configuration.

## Rate-limit deployment constraint

- Process-local rate limiting is for single-instance development only. Before a multi-instance production deployment, use shared rate-limit storage or enforce equivalent limits at the edge.
