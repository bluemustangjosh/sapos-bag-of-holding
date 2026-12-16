export const version = 6;

const invalidReleaseDate = (column) => `${column} IS NOT NULL AND (
	length(${column}) != 10
	OR ${column} NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
	OR date(${column}, '+0 days') IS NULL
	OR date(${column}, '+0 days') != ${column}
)`;

export function up(db) {
	const invalidProduct = db.prepare(`SELECT id FROM products WHERE ${invalidReleaseDate('release_date')} LIMIT 1`).get();
	if (invalidProduct) throw new Error(`Migration 006 found an invalid release date on product ${invalidProduct.id}.`);

	db.exec(`
		CREATE TRIGGER products_release_date_insert_guard BEFORE INSERT ON products
		WHEN ${invalidReleaseDate('NEW.release_date')}
		BEGIN SELECT RAISE(ABORT, 'Release date must be a real YYYY-MM-DD calendar date'); END;
		CREATE TRIGGER products_release_date_update_guard BEFORE UPDATE OF release_date ON products
		WHEN ${invalidReleaseDate('NEW.release_date')}
		BEGIN SELECT RAISE(ABORT, 'Release date must be a real YYYY-MM-DD calendar date'); END;
	`);
}
