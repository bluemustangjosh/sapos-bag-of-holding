import session from 'express-session';

const IDLE_TIMEOUT_MS = 60 * 60 * 1000;

function expirationFor(sessionData) {
	const expires = sessionData.cookie?.expires;
	if (expires) {
		const timestamp = new Date(expires).getTime();
		if (!Number.isFinite(timestamp)) throw new Error('Session expiration is invalid.');
		return timestamp;
	}
	return Date.now() + Math.min(sessionData.cookie?.originalMaxAge ?? IDLE_TIMEOUT_MS, IDLE_TIMEOUT_MS);
}

export class SQLiteSessionStore extends session.Store {
	constructor(db) {
		super();
		this.db = db;
		this.getStatement = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
		this.setStatement = db.prepare(`
			INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
			ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
		`);
		this.touchStatement = db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?');
		this.destroyStatement = db.prepare('DELETE FROM sessions WHERE sid = ?');
		this.cleanupStatement = db.prepare(`
			DELETE FROM sessions
			WHERE sid IN (
				SELECT sid FROM sessions WHERE expires <= ? ORDER BY expires LIMIT ?
			)
		`);
	}

	get(sid, callback) {
		try {
			const row = this.getStatement.get(sid);
			if (!row) return callback(null, null);
			if (row.expires <= Date.now()) {
				this.destroyStatement.run(sid);
				return callback(null, null);
			}
			callback(null, JSON.parse(row.sess));
		} catch (error) {
			callback(error);
		}
	}

	set(sid, sessionData, callback = () => {}) {
		try {
			this.setStatement.run(sid, JSON.stringify(sessionData), expirationFor(sessionData));
			callback(null);
		} catch (error) {
			callback(error);
		}
	}

	touch(sid, sessionData, callback = () => {}) {
		try {
			this.touchStatement.run(expirationFor(sessionData), sid);
			callback(null);
		} catch (error) {
			callback(error);
		}
	}

	destroy(sid, callback = () => {}) {
		try {
			this.destroyStatement.run(sid);
			callback(null);
		} catch (error) {
			callback(error);
		}
	}

	cleanupExpired(now = Date.now(), limit = 500) {
		return this.cleanupStatement.run(now, limit).changes;
	}
}

export { IDLE_TIMEOUT_MS };
