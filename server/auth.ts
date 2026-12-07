import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { database, now } from './database.ts';

export const SESSION_COOKIE = 'kestrel_session';
export const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
// This work factor is intentionally expensive; each account gets a unique salt.
const SCRYPT_OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export interface AuthenticatedAccount {
  uid: string;
  email: string;
}

export async function hashPassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, 64, SCRYPT_OPTIONS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createAccount(
  email: string,
  password: string,
): Promise<AuthenticatedAccount> {
  const salt = randomBytes(16);
  const passwordHash = await hashPassword(password, salt);
  const account = { uid: randomUUID(), email: email.trim().toLowerCase() };
  database
    .prepare(
      'INSERT INTO accounts (uid, email, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(account.uid, account.email, passwordHash.toString('hex'), salt.toString('hex'), now());
  return account;
}

export async function verifyCredentials(
  email: string,
  password: string,
): Promise<AuthenticatedAccount | null> {
  const row = database
    .prepare(
      'SELECT uid, email, password_hash, password_salt FROM accounts WHERE email = ? COLLATE NOCASE',
    )
    .get(email.trim()) as
    { uid: string; email: string; password_hash: string; password_salt: string } | undefined;

  // Hash a missing account with a fixed salt to reduce timing differences between valid and invalid emails.
  const salt = row ? Buffer.from(row.password_salt, 'hex') : Buffer.alloc(16);
  const expected = row ? Buffer.from(row.password_hash, 'hex') : Buffer.alloc(64);
  const actual = await hashPassword(password, salt);
  const valid = timingSafeEqual(expected, actual);
  return valid && row ? { uid: row.uid, email: row.email } : null;
}

export function createSession(accountUid: string): string {
  const token = randomBytes(32).toString('base64url');
  const issuedAt = now();
  // Persist only a digest so a database read cannot be replayed as a session cookie.
  database
    .prepare(
      'INSERT INTO sessions (token_hash, account_uid, expires_at, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(hashSessionToken(token), accountUid, issuedAt + SESSION_LIFETIME_MS, issuedAt);
  return token;
}

export function getSession(token: string | undefined): AuthenticatedAccount | null {
  if (!token || token.length > 128) return null;
  const tokenHash = hashSessionToken(token);
  const account = database
    .prepare(
      `SELECT a.uid, a.email
       FROM sessions s JOIN accounts a ON a.uid = s.account_uid
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(tokenHash, now()) as AuthenticatedAccount | undefined;
  if (!account) {
    database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
    return null;
  }
  return account;
}

export function revokeSession(token: string | undefined): void {
  if (token)
    database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token));
}
