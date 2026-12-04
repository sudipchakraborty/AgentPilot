import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, stringOf, userColumns } from './model.ts';
import type { Viewer } from './model.ts';
import { sha256 } from './workspace.ts';

export function emailOf(value: unknown): string {
  const email = stringOf(value, 'Email', 254).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  return email;
}

/** Hash a locally managed account password with a unique salt. */
export function hashPassword(value: unknown): string {
  const password = stringOf(value, 'Password', 256);
  if (password.length < 12) throw new HttpError(400, 'Use a password with at least 12 characters.');
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

type Account = Viewer & { password_hash: string };

/** Exchange a valid local password for an expiring, opaque session. */
export function login(db: Db, email: unknown, password: unknown, now: string): string {
  const value = stringOf(password, 'Password', 256);
  const candidates = all<Account>(db, 'SELECT ' + userColumns + ',password_hash FROM users WHERE email=? AND password_hash IS NOT NULL ORDER BY rowid', emailOf(email));
  let principal: Account | undefined;
  for (const candidate of candidates.length ? candidates : [{ password_hash: 'invalid:' + '00'.repeat(64) } as Account]) {
    const [salt, stored] = candidate.password_hash.split(':');
    if (timingSafeEqual(scryptSync(value, salt, 64), Buffer.from(stored, 'hex')) && candidate.id) {
      principal = candidate;
      break;
    }
  }
  if (!principal) throw new HttpError(401, 'Email or password did not match.');
  const token = randomBytes(32).toString('hex');
  tx(db, () => {
    run(db, 'DELETE FROM sessions WHERE expires_at<=?', now);
    run(db, 'INSERT INTO sessions VALUES (?,?,?)', sha256(token), principal.id,
      new Date(Date.parse(now) + 12 * 3600_000).toISOString());
  });
  return token;
}

export function sessionUser(db: Db, token: string, now: string): Viewer | undefined {
  return one<Viewer>(db, 'SELECT ' + userColumns + ' FROM users WHERE id=(SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?)', sha256(token), now);
}

export function logout(db: Db, token: string): void {
  run(db, 'DELETE FROM sessions WHERE token_hash=?', sha256(token));
}
