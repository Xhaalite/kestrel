import type { Request, Response } from 'express';
import {
  SESSION_COOKIE,
  SESSION_LIFETIME_MS,
  createAccount,
  createSession,
  getSession,
  revokeSession,
  verifyCredentials,
} from '../auth.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readSessionCookie(req: Request): string | undefined {
  for (const part of (req.headers.cookie || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    if (part.slice(0, separator).trim() === SESSION_COOKIE) return part.slice(separator + 1).trim();
  }
  return undefined;
}

function setSessionCookie(res: Response, token: string): void {
  const attributes = [
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_LIFETIME_MS / 1000)}`,
    ...(process.env.NODE_ENV === 'production' ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${attributes.join('; ')}`);
}

export async function register(req: Request, res: Response): Promise<void> {
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as { email?: unknown; password?: unknown })
      : {};
  const { email, password } = body;
  if (
    typeof email !== 'string' ||
    email.length > 254 ||
    !EMAIL_RE.test(email.trim()) ||
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 1024
  ) {
    res
      .status(400)
      .json({ error: 'Enter a valid email address and a password of at least 12 characters.' });
    return;
  }
  try {
    const account = await createAccount(email, password);
    setSessionCookie(res, createSession(account.uid));
    res.status(201).json({ user: account });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('UNIQUE constraint failed: accounts.email')
    ) {
      res.status(409).json({ error: 'An account with that email already exists.' });
      return;
    }
    throw error;
  }
}

export async function login(req: Request, res: Response): Promise<void> {
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as { email?: unknown; password?: unknown })
      : {};
  const { email, password } = body;
  if (
    typeof email !== 'string' ||
    email.length > 254 ||
    typeof password !== 'string' ||
    password.length > 1024
  ) {
    res.status(400).json({ error: 'Invalid email or password.' });
    return;
  }
  const account = await verifyCredentials(email, password);
  if (!account) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  setSessionCookie(res, createSession(account.uid));
  res.json({ user: account });
}

export function currentSession(req: Request, res: Response): void {
  const token = readSessionCookie(req);
  const account = getSession(token);
  if (!account) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  res.json({ user: account });
}

export function logout(req: Request, res: Response): void {
  revokeSession(readSessionCookie(req));
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
  );
  res.status(204).end();
}
