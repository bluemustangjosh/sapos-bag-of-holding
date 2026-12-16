import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { migrate, openDatabase } from './migrate.js';
import {
	promoteSuperAdministrator,
	provisionAdministrator,
	recoverAdministrator,
	recoverSuperAdministrator,
} from './user.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));

function required(name) {
	const value = process.env[name];
	if (!value) throw new Error(`${name} must be supplied through the trusted operator environment.`);
	return value;
}

async function main() {
	const action = process.argv[2];
	if (!['provision', 'recover', 'promote-super-admin', 'recover-super-admin'].includes(action)) {
		throw new Error('Usage: npm run provision-admin -- <provision|recover|promote-super-admin|recover-super-admin>');
	}
	const hierarchyActions = ['promote-super-admin', 'recover-super-admin'].includes(action);
	if (hierarchyActions && !process.env.DB_FILE) {
		throw new Error('DB_FILE must explicitly identify the approved database for Super Administrator operations.');
	}
	const db = openDatabase(process.env.DB_FILE || path.join(serverDir, 'catalog.sqlite'));
	try {
		if (hierarchyActions) {
			const migrationTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
			if (!migrationTable || !db.prepare('SELECT 1 FROM schema_migrations WHERE version = 3').get()) {
				throw new Error('Migration 003 must be applied and verified before Super Administrator operations.');
			}
		} else {
			await migrate(db);
		}
		let result;
		if (action === 'provision') {
			result = await provisionAdministrator(db, {
				username: required('ADMIN_USERNAME'),
				firstName: required('ADMIN_FIRST_NAME'),
				lastName: required('ADMIN_LAST_NAME'),
				email: required('ADMIN_EMAIL'),
				password: required('ADMIN_PASSWORD'),
			});
		} else if (action === 'recover') {
			result = await recoverAdministrator(
				db,
				required('ADMIN_USERNAME'),
				required('ADMIN_PASSWORD'),
			);
		} else if (action === 'promote-super-admin') {
			const usernameArgumentIndex = process.argv.indexOf('--username');
			const username = usernameArgumentIndex >= 0 ? process.argv[usernameArgumentIndex + 1] : '';
			if (!username || username.startsWith('--')) throw new Error('Supply the account username with --username <username>.');
			if (!stdin.isTTY) throw new Error('Super Administrator promotion requires an interactive terminal confirmation.');
			const readline = createInterface({ input: stdin, output: stdout });
			let confirmation;
			try {
				confirmation = await readline.question(`Type ${username} to confirm Super Administrator promotion: `);
			} finally {
				readline.close();
			}
			result = promoteSuperAdministrator(db, username, confirmation);
		} else {
			result = await recoverSuperAdministrator(
				db,
				required('ADMIN_USERNAME'),
				required('ADMIN_PASSWORD'),
			);
		}
		if (result.errors.length) throw new Error(result.errors.join(' '));
		const messages = {
			provision: `Administrator account ${result.account.username} provisioned.`,
			recover: 'Administrator password updated; existing sessions were invalidated.',
			'promote-super-admin': `Account ${result.account.username} explicitly promoted to Super Administrator.`,
			'recover-super-admin': 'Super Administrator password updated; existing sessions were invalidated.',
		};
		console.log(messages[action]);
	} finally {
		db.close();
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
