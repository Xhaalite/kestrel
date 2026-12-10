import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  SESSION_COOKIE,
  getSession,
  revokeSession,
  type AuthenticatedAccount,
} from './server/auth.ts';
import { database, now, withTransaction } from './server/database.ts';
import { fetchLinkPage, LinkFetchError, parseHttpUrl } from './server/linkMetadata.ts';
import authRoutes from './server/routes/authRoutes.ts';

interface AuthenticatedRequest extends Request {
  account?: AuthenticatedAccount;
}

const PORT = Number(process.env.PORT || 3000);
const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const MEDIA_FILE_ID_RE = /^[a-f0-9]{32}$/;
fs.mkdirSync(UPLOADS_ROOT, { recursive: true, mode: 0o700 });

const ALLOWED_MIMES: Record<
  string,
  { category: 'image' | 'audio' | 'video' | 'encrypted'; maxBytes: number }
> = {
  'image/jpeg': { category: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/png': { category: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/webp': { category: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/gif': { category: 'image', maxBytes: 5 * 1024 * 1024 },
  'audio/mpeg': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'audio/mp3': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'audio/wav': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'audio/ogg': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'audio/webm': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'audio/mp4': { category: 'audio', maxBytes: 10 * 1024 * 1024 },
  'video/mp4': { category: 'video', maxBytes: 25 * 1024 * 1024 },
  'video/webm': { category: 'video', maxBytes: 25 * 1024 * 1024 },
  'video/quicktime': { category: 'video', maxBytes: 25 * 1024 * 1024 },
  'application/octet-stream': { category: 'encrypted', maxBytes: 25 * 1024 * 1024 + 16 },
};

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key && value) cookies.set(key, value);
  }
  return cookies;
}

function requestSession(req: Request): AuthenticatedAccount | null {
  return getSession(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  // The account identity comes exclusively from the server-validated session cookie.
  const account = requestSession(req);
  if (!account) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.account = account;
  next();
}

function authenticatedUid(req: AuthenticatedRequest): string {
  if (!req.account) throw new Error('Authentication middleware invariant violated.');
  return req.account.uid;
}

function configuredOrigin(host: string | undefined): string | undefined {
  if (process.env.APP_ORIGIN) return process.env.APP_ORIGIN;
  if (host && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
    return `http://${host.toLowerCase()}`;
  }
  return undefined;
}

function guardOrigin(req: Request, res: Response, next: NextFunction): void {
  const expectedOrigin = configuredOrigin(req.get('host'));
  if (!expectedOrigin) {
    res.status(403).json({ error: 'Configure APP_ORIGIN to serve a non-loopback host.' });
    return;
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  if (req.get('sec-fetch-site') === 'cross-site') {
    res.status(403).json({ error: 'Request origin is not allowed.' });
    return;
  }
  const origin = req.get('origin');
  if (!origin) {
    next();
    return;
  }
  // Same-origin checks complement SameSite cookies for state-changing requests.
  if (origin !== expectedOrigin) {
    res.status(403).json({ error: 'Request origin is not allowed.' });
    return;
  }
  next();
}

function requireObjectBody(req: Request, res: Response): Record<string, unknown> | null {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    res.status(400).json({ error: 'A JSON object is required.' });
    return null;
  }
  return req.body as Record<string, unknown>;
}

class RequestValidationError extends Error {}

function readString(value: unknown, maximum: number, field: string, required = false): string {
  if (typeof value !== 'string' || value.length > maximum || (required && !value.trim())) {
    throw new RequestValidationError(`${field} is invalid.`);
  }
  return value;
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new RequestValidationError(`${field} is invalid.`);
  return value;
}

function readLinkMetadata(value: unknown): string {
  const raw = readString(value, 2000, 'Link metadata');
  if (!raw) return '';
  let metadata: unknown;
  try {
    metadata = JSON.parse(raw);
  } catch {
    throw new RequestValidationError('Link metadata is invalid.');
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new RequestValidationError('Link metadata is invalid.');
  }
  const fields = metadata as Record<string, unknown>;
  const url = readString(fields.url, 2048, 'Link URL', true);
  const title = readString(fields.title, 200, 'Link title');
  const description = readString(fields.description, 300, 'Link description');
  const image = readString(fields.image, 2048, 'Link image');
  if (!parseHttpUrl(url) || (image && !parseHttpUrl(image))) {
    throw new RequestValidationError('Link metadata URLs must use HTTP or HTTPS.');
  }
  return JSON.stringify({ url, title, description, image });
}

function profileFromRow(row: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!row) return null;
  return {
    uid: row.uid,
    handle: row.handle,
    displayName: row.display_name,
    bio: row.bio,
    avatarUrl: storedMediaUrl(row.uid, row.avatar_url),
    bannerUrl: storedMediaUrl(row.uid, row.banner_url),
    publicKeyJwk: row.public_key_jwk,
    keyFingerprint: row.key_fingerprint,
    isDiscoverable: Boolean(row.is_discoverable),
    followersCount: row.followers_count,
    followingCount: row.following_count,
    postsCount: row.posts_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getProfile(uid: string): Record<string, unknown> | null {
  return profileFromRow(
    database.prepare('SELECT * FROM profiles WHERE uid = ?').get(uid) as
      Record<string, unknown> | undefined,
  );
}

function getVault(uid: string): Record<string, unknown> | null {
  const row = database
    .prepare(`SELECT v.*, a.email FROM vaults v JOIN accounts a ON a.uid = v.uid WHERE v.uid = ?`)
    .get(uid) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    uid,
    email: row.email,
    encryptedPrivateKey: row.encrypted_private_key,
    keySalt: row.key_salt,
    keyIv: row.key_iv,
    pushEnabled: Boolean(row.push_enabled),
    theme: row.theme,
    updatedAt: row.updated_at,
  };
}

function postFromRow(row: Record<string, unknown>): Record<string, unknown> {
  const linkMetadataStr = String(row.link_metadata || '');
  let linkMetadata = null;
  if (linkMetadataStr && !row.is_encrypted) {
    try {
      linkMetadata = JSON.parse(readLinkMetadata(linkMetadataStr));
    } catch (error) {
      if (!(error instanceof RequestValidationError)) throw error;
      console.warn('Ignoring invalid stored link metadata.');
    }
  }

  return {
    id: row.id,
    authorUid: row.author_uid,
    authorHandle: row.author_handle,
    authorName: row.author_name,
    authorAvatar: storedMediaUrl(row.author_uid, row.author_avatar),
    content: row.content,
    encryptionIv: row.encryption_iv,
    isEncrypted: Boolean(row.is_encrypted),
    visibility: row.visibility,
    hashtags: JSON.parse(String(row.hashtags)),
    mentions: JSON.parse(String(row.mentions)),
    linkMetadata,
    mediaUrl: storedMediaUrl(row.author_uid, row.media_url),
    mediaType: row.media_type,
    mediaName: row.media_name,
    mediaIv: row.media_iv,
    parentPostId: row.parent_post_id,
    repostOfId: row.repost_of_id,
    likesCount: row.likes_count,
    repliesCount: row.replies_count,
    repostsCount: row.reposts_count,
    edited: Boolean(row.edited),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function conversationFromRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    participants: [row.participant_a, row.participant_b],
    lastMessageCiphertext: row.last_message_ciphertext,
    lastMessageIv: row.last_message_iv,
    lastSenderUid: row.last_sender_uid,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function notificationFromRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    recipientUid: row.recipient_uid,
    actorUid: row.actor_uid,
    actorHandle: row.actor_handle,
    actorName: row.actor_name,
    actorAvatar: storedMediaUrl(row.actor_uid, row.actor_avatar),
    type: row.type,
    postId: row.post_id,
    snippet: row.snippet,
    read: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

function createNotification(
  actorUid: string,
  recipientUid: string,
  type: string,
  postId = '',
  snippet = '',
): void {
  if (!recipientUid || actorUid === recipientUid) return;
  const actor = database
    .prepare('SELECT handle, display_name FROM profiles WHERE uid = ?')
    .get(actorUid) as { handle: string; display_name: string } | undefined;
  if (!actor) return;
  database
    .prepare(
      'INSERT INTO notifications (id, recipient_uid, actor_uid, type, post_id, snippet, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      crypto.randomUUID().replace(/-/g, ''),
      recipientUid,
      actorUid,
      type,
      postId,
      snippet.slice(0, 140),
      now(),
    );
}

function requireSafeId(value: unknown): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value))
    throw new RequestValidationError('Invalid identifier.');
  return value;
}

function validateProfileMediaUrl(uid: string, url: string): void {
  if (url && !storedMediaUrl(uid, url)) {
    throw new RequestValidationError('Media must be uploaded to this account first.');
  }
}

function storedMediaUrl(uid: unknown, url: unknown): string {
  if (typeof uid !== 'string' || !SAFE_ID_RE.test(uid) || typeof url !== 'string') return '';
  const prefix = `/api/media/${uid}/`;
  return url.startsWith(prefix) && MEDIA_FILE_ID_RE.test(url.slice(prefix.length)) ? url : '';
}

function readAttachmentUrl(
  uid: string,
  value: unknown,
  mediaType: string,
  encrypted: boolean,
): string {
  const url = readString(value ?? '', 500, 'Media URL');
  validateProfileMediaUrl(uid, url);
  if (!url) return url;
  const metadata = readMediaMetadata(uid, url.split('/').at(-1) ?? '');
  const expectedCategory = encrypted ? 'encrypted' : mediaType;
  if (!metadata || metadata.category !== expectedCategory || mediaType === 'none') {
    throw new RequestValidationError('Attachment format does not match its post or message.');
  }
  return url;
}

function readMediaMetadata(uid: string, fileId: string) {
  const metadataPath = safeMediaPath(uid, `${fileId}_meta`);
  if (!metadataPath || !fs.existsSync(metadataPath)) return null;
  const data: unknown = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  if (!data || typeof data !== 'object' || !('mimeType' in data)) return null;
  const mimeType = data.mimeType;
  if (typeof mimeType !== 'string' || !Object.hasOwn(ALLOWED_MIMES, mimeType)) return null;
  return { mimeType, category: ALLOWED_MIMES[mimeType].category };
}

function canReadMedia(viewer: string, owner: string, url: string, encrypted: boolean): boolean {
  if (viewer === owner) return true;
  if (encrypted) {
    return Boolean(
      database
        .prepare(
          "SELECT 1 FROM messages WHERE media_url <> '' AND media_url = ? AND sender_uid = ? AND recipient_uid = ?",
        )
        .get(url, owner, viewer),
    );
  }
  return Boolean(
    database
      .prepare(
        `SELECT 1 FROM profiles WHERE uid = ? AND (avatar_url = ? OR banner_url = ?)
     UNION ALL
     SELECT 1 FROM posts WHERE author_uid = ? AND visibility = 'public'
       AND (media_url = ? OR author_avatar = ?)
     LIMIT 1`,
      )
      .get(owner, url, url, owner, url, url),
  );
}

function handleValidationError(res: Response, error: unknown): void {
  if (error instanceof RequestValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  console.error('API operation failed:', error instanceof Error ? error.name : 'Unknown error');
  res.status(500).json({ error: 'The request could not be completed.' });
}

function getUserMediaDir(uid: string): string {
  if (!SAFE_ID_RE.test(uid)) throw new RequestValidationError('Invalid account identifier.');
  return path.resolve(UPLOADS_ROOT, uid);
}

function safeMediaPath(uid: string, fileId: string): string | null {
  if (!SAFE_ID_RE.test(uid) || !SAFE_ID_RE.test(fileId)) return null;
  const userDir = getUserMediaDir(uid);
  const filePath = path.resolve(userDir, fileId);
  return filePath.startsWith(userDir + path.sep) ? filePath : null;
}

export function createApp() {
  const app = express();
  let activePreviews = 0;
  let activeUploads = 0;
  app.disable('x-powered-by');
  app.disable('etag');
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  });
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com",
          "img-src 'self' blob: data:",
          "media-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-ancestors 'none'",
          "form-action 'self'",
        ].join('; '),
      );
    }
    next();
  });
  app.use(guardOrigin);
  app.use(express.json({ limit: '1mb', strict: true, inflate: false }));

  app.get('/api/health', (_req, res) => {
    database.prepare('SELECT 1').get();
    res.json({ ok: true, database: 'sqlite' });
  });
  app.use('/api/auth', authRoutes);

  app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    const profile = getProfile(uid);
    if (!profile) {
      res.json({ profile: null });
      return;
    }
    const vault = getVault(uid);
    const profiles = (
      database
        .prepare(
          'SELECT * FROM profiles WHERE is_discoverable = 1 ORDER BY created_at DESC LIMIT 100',
        )
        .all() as Record<string, unknown>[]
    ).map((row) => profileFromRow(row));
    const postRows = database
      .prepare(
        // Private encrypted posts are visible only to their author.
        `SELECT * FROM posts
         WHERE visibility = 'public' OR author_uid = ?
         ORDER BY created_at DESC LIMIT 180`,
      )
      .all(uid) as Record<string, unknown>[];
    const follows = database
      .prepare('SELECT following_uid FROM follows WHERE follower_uid = ?')
      .all(uid) as { following_uid: string }[];
    const bookmarks = database.prepare('SELECT post_id FROM bookmarks WHERE uid = ?').all(uid) as {
      post_id: string;
    }[];
    const likes = database.prepare('SELECT post_id FROM likes WHERE uid = ?').all(uid) as {
      post_id: string;
    }[];
    const conversations = database
      .prepare(
        `SELECT * FROM conversations WHERE participant_a = ? OR participant_b = ? ORDER BY updated_at DESC`,
      )
      .all(uid, uid) as Record<string, unknown>[];
    const notifications = database
      .prepare(
        `SELECT n.*, p.handle AS actor_handle, p.display_name AS actor_name, p.avatar_url AS actor_avatar
         FROM notifications n JOIN profiles p ON p.uid = n.actor_uid
         WHERE n.recipient_uid = ? ORDER BY n.created_at DESC LIMIT 50`,
      )
      .all(uid) as Record<string, unknown>[];
    res.json({
      profile,
      vault,
      profiles,
      posts: postRows.map(postFromRow),
      follows: follows.map((row) => row.following_uid),
      bookmarks: bookmarks.map((row) => row.post_id),
      likes: likes.map((row) => row.post_id),
      conversations: conversations.map(conversationFromRow),
      notifications: notifications.map(notificationFromRow),
    });
  });

  app.get('/api/profiles/:uid', requireAuth, (req: AuthenticatedRequest, res) => {
    const profile = getProfile(String(req.params.uid));
    if (!profile) {
      res.json({ profile: null });
      return;
    }
    if (!profile.isDiscoverable && profile.uid !== authenticatedUid(req)) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    res.json({ profile });
  });

  app.get('/api/vault', requireAuth, (req: AuthenticatedRequest, res) => {
    const vault = getVault(authenticatedUid(req));
    res.json({ vault });
  });

  app.post('/api/account/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const uid = authenticatedUid(req);
    try {
      const handle = readString(body.handle, 30, 'Handle', true).toLowerCase();
      const displayName = readString(body.displayName, 50, 'Display name', true).trim();
      const publicKeyJwk = readString(body.publicKeyJwk, 32768, 'Public key', true);
      const keyFingerprint = readString(body.keyFingerprint, 128, 'Key fingerprint', true);
      const encryptedPrivateKey = readString(
        body.encryptedPrivateKey,
        32768,
        'Encrypted private key',
        true,
      );
      const keySalt = readString(body.keySalt, 256, 'Key salt', true);
      const keyIv = readString(body.keyIv, 256, 'Key IV', true);
      const theme = body.theme === 'dark' || body.theme === 'system' ? body.theme : 'light';
      if (!/^[a-z0-9_]{3,30}$/.test(handle))
        throw new RequestValidationError('Handle must use 3-30 letters, numbers, or underscores.');
      const avatarUrl = readString(body.avatarUrl ?? '', 500, 'Avatar URL');
      validateProfileMediaUrl(uid, avatarUrl);
      const timestamp = now();
      withTransaction(() => {
        database
          .prepare(
            `INSERT INTO profiles
              (uid, handle, display_name, avatar_url, public_key_jwk, key_fingerprint, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            uid,
            handle,
            displayName,
            avatarUrl,
            publicKeyJwk,
            keyFingerprint,
            timestamp,
            timestamp,
          );
        database
          .prepare(
            `INSERT INTO vaults
              (uid, encrypted_private_key, key_salt, key_iv, theme, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(uid, encryptedPrivateKey, keySalt, keyIv, theme, timestamp);
      });
      res.status(201).json({ profile: getProfile(uid), vault: getVault(uid) });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('UNIQUE constraint failed: profiles.handle')
      ) {
        res.status(409).json({ error: 'That handle is already taken.' });
        return;
      }
      handleValidationError(res, error);
    }
  });

  app.put('/api/account/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const uid = authenticatedUid(req);
    try {
      const handle = readString(body.handle, 30, 'Handle', true).toLowerCase();
      const displayName = readString(body.displayName, 50, 'Display name', true).trim();
      const bio = readString(body.bio, 160, 'Bio');
      const avatarUrl = readString(body.avatarUrl, 500, 'Avatar URL');
      const bannerUrl = readString(body.bannerUrl, 500, 'Banner URL');
      validateProfileMediaUrl(uid, avatarUrl);
      validateProfileMediaUrl(uid, bannerUrl);
      const isDiscoverable = readBoolean(body.isDiscoverable, 'Discoverability');
      if (!/^[a-z0-9_]{3,30}$/.test(handle))
        throw new RequestValidationError('Handle must use 3-30 letters, numbers, or underscores.');
      const result = database
        .prepare(
          `UPDATE profiles
           SET handle = ?, display_name = ?, bio = ?, avatar_url = ?, banner_url = ?, is_discoverable = ?, updated_at = ?
           WHERE uid = ?`,
        )
        .run(handle, displayName, bio, avatarUrl, bannerUrl, Number(isDiscoverable), now(), uid);
      if (Number(result.changes) === 0) {
        res.status(404).json({ error: 'Profile not found.' });
        return;
      }
      res.json({ profile: getProfile(uid) });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('UNIQUE constraint failed: profiles.handle')
      ) {
        res.status(409).json({ error: 'That handle is already taken.' });
        return;
      }
      handleValidationError(res, error);
    }
  });

  app.put('/api/account/vault', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const sets: string[] = [];
    const values: (string | number)[] = [];
    try {
      if (body.theme !== undefined) {
        if (!['light', 'dark', 'system'].includes(String(body.theme)))
          throw new RequestValidationError('Theme is invalid.');
        sets.push('theme = ?');
        values.push(String(body.theme));
      }
      if (body.pushEnabled !== undefined) {
        sets.push('push_enabled = ?');
        values.push(Number(readBoolean(body.pushEnabled, 'Notification preference')));
      }
      if (sets.length === 0) {
        res.status(400).json({ error: 'No vault preferences provided.' });
        return;
      }
      sets.push('updated_at = ?');
      values.push(now(), authenticatedUid(req));
      database.prepare(`UPDATE vaults SET ${sets.join(', ')} WHERE uid = ?`).run(...values);
      res.json({ vault: getVault(authenticatedUid(req)) });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.put('/api/account/keys', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const uid = authenticatedUid(req);
      const previousPublicKey = readString(
        body.previousPublicKey,
        32768,
        'Previous public key',
        true,
      );
      const publicKeyJwk = readString(body.publicKeyJwk, 32768, 'Public key', true);
      const keyFingerprint = readString(body.keyFingerprint, 128, 'Key fingerprint', true);
      const encryptedPrivateKey = readString(
        body.encryptedPrivateKey,
        32768,
        'Encrypted private key',
        true,
      );
      const keySalt = readString(body.keySalt, 256, 'Key salt', true);
      const keyIv = readString(body.keyIv, 256, 'Key IV', true);
      const rotated = withTransaction(() => {
        const result = database
          .prepare(
            `UPDATE profiles SET public_key_jwk = ?, key_fingerprint = ?, updated_at = ?
             WHERE uid = ? AND public_key_jwk = ? AND EXISTS (SELECT 1 FROM vaults WHERE uid = ?)`,
          )
          .run(publicKeyJwk, keyFingerprint, now(), uid, previousPublicKey, uid);
        if (!result.changes) return false;
        database
          .prepare(
            'UPDATE vaults SET encrypted_private_key = ?, key_salt = ?, key_iv = ?, updated_at = ? WHERE uid = ?',
          )
          .run(encryptedPrivateKey, keySalt, keyIv, now(), uid);
        return true;
      });
      if (!rotated) {
        res.status(409).json({ error: 'Your vault changed. Reload before rotating your keys.' });
        return;
      }
      res.json({ profile: getProfile(uid), vault: getVault(uid) });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.post('/api/posts', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const uid = authenticatedUid(req);
    try {
      const content = readString(body.content, 1200, 'Post content');
      const isEncrypted = readBoolean(body.isEncrypted, 'Encryption flag');
      if (isEncrypted && content.length > 1200)
        throw new RequestValidationError('Encrypted posts cannot exceed 1200 characters.');
      if (!isEncrypted && content.length > 280)
        throw new RequestValidationError('Posts cannot exceed 280 characters.');
      const mediaType = readString(body.mediaType ?? 'none', 16, 'Media type');
      if (!['none', 'image', 'audio', 'video'].includes(mediaType))
        throw new RequestValidationError('Media type is invalid.');
      const parentPostId = body.parentPostId ? requireSafeId(body.parentPostId) : '';
      const repostOfId = body.repostOfId ? requireSafeId(body.repostOfId) : '';
      const id = crypto.randomUUID().replace(/-/g, '');
      const timestamp = now();
      const author = database.prepare('SELECT * FROM profiles WHERE uid = ?').get(uid) as
        { uid: string; handle: string; display_name: string; avatar_url: string } | undefined;
      if (!author) {
        res.status(409).json({ error: 'Complete profile registration before posting.' });
        return;
      }
      const hashtags = isEncrypted
        ? []
        : Array.from(
            new Set(
              (content.match(/#[a-zA-Z0-9_]{1,39}/g) || []).map((tag) =>
                tag.slice(1).toLowerCase(),
              ),
            ),
          ).slice(0, 10);
      const mentions = isEncrypted
        ? []
        : Array.from(
            new Set(
              (content.match(/@[a-zA-Z0-9_]{3,30}/g) || []).map((mention) =>
                mention.slice(1).toLowerCase(),
              ),
            ),
          ).slice(0, 10);
      if (!content && mediaType === 'none' && !repostOfId)
        throw new RequestValidationError('Post cannot be empty.');
      withTransaction(() => {
        const parent = parentPostId
          ? (database
              .prepare('SELECT author_uid, visibility FROM posts WHERE id = ?')
              .get(parentPostId) as { author_uid: string; visibility: string } | undefined)
          : undefined;
        if (
          parentPostId &&
          (!parent || (parent.visibility !== 'public' && parent.author_uid !== uid))
        ) {
          throw new RequestValidationError('Reply target not found.');
        }
        const original = repostOfId
          ? (database
              .prepare('SELECT author_uid, visibility FROM posts WHERE id = ?')
              .get(repostOfId) as { author_uid: string; visibility: string } | undefined)
          : undefined;
        if (
          repostOfId &&
          (!original || (original.visibility !== 'public' && original.author_uid !== uid))
        ) {
          throw new RequestValidationError('Repost target not found.');
        }
        database
          .prepare(
            `INSERT INTO posts
            (id, author_uid, author_handle, author_name, author_avatar, content, encryption_iv, is_encrypted,
             visibility, hashtags, mentions, link_metadata, media_url, media_type, media_name, media_iv, parent_post_id,
             repost_of_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            uid,
            author.handle,
            author.display_name,
            author.avatar_url,
            content,
            readString(body.encryptionIv ?? '', 8192, 'Encryption IV'),
            Number(isEncrypted),
            isEncrypted ? 'private' : 'public',
            JSON.stringify(isEncrypted ? [] : hashtags),
            JSON.stringify(isEncrypted ? [] : mentions),
            isEncrypted ? '' : readLinkMetadata(body.linkMetadata ?? ''),
            readAttachmentUrl(uid, body.mediaUrl, mediaType, isEncrypted),
            mediaType,
            readString(body.mediaName ?? '', 120, 'Media name'),
            readString(body.mediaIv ?? '', 256, 'Media IV'),
            parentPostId,
            repostOfId,
            timestamp,
            timestamp,
          );
        database
          .prepare(
            'UPDATE profiles SET posts_count = posts_count + 1, updated_at = ? WHERE uid = ?',
          )
          .run(timestamp, uid);
        if (parentPostId) {
          database
            .prepare('UPDATE posts SET replies_count = replies_count + 1 WHERE id = ?')
            .run(parentPostId);
          if (parent && !isEncrypted)
            createNotification(uid, parent.author_uid, 'reply', id, content);
        }
        if (repostOfId) {
          database
            .prepare('UPDATE posts SET reposts_count = reposts_count + 1 WHERE id = ?')
            .run(repostOfId);
          if (original && !isEncrypted)
            createNotification(uid, original.author_uid, 'repost', repostOfId, content);
        }
        for (const mention of mentions) {
          const target = database
            .prepare('SELECT uid FROM profiles WHERE handle = ? COLLATE NOCASE')
            .get(mention) as { uid: string } | undefined;
          if (target) createNotification(uid, target.uid, 'mention', id, content);
        }
      });
      res.status(201).json({ id });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.put('/api/posts/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const id = String(req.params.id);
    const uid = authenticatedUid(req);
    try {
      const content = readString(body.content, 1200, 'Post content');
      const isEncrypted = readBoolean(body.isEncrypted, 'Encryption flag');
      if (content.length > (isEncrypted ? 1200 : 280))
        throw new RequestValidationError('Post content exceeds its limit.');
      const post = database
        .prepare('SELECT * FROM posts WHERE id = ? AND author_uid = ?')
        .get(id, uid) as Record<string, unknown> | undefined;
      if (!post) {
        res.status(404).json({ error: 'Post not found.' });
        return;
      }
      if (Number(isEncrypted) !== Number(post.is_encrypted))
        throw new RequestValidationError('Post encryption mode cannot be changed.');
      if (!content && post.media_type === 'none' && !post.repost_of_id)
        throw new RequestValidationError('Post cannot be empty.');
      const hashtags = isEncrypted
        ? []
        : Array.from(
            new Set(
              (content.match(/#[a-zA-Z0-9_]{1,39}/g) || []).map((tag) =>
                tag.slice(1).toLowerCase(),
              ),
            ),
          ).slice(0, 10);
      const mentions = isEncrypted
        ? []
        : Array.from(
            new Set(
              (content.match(/@[a-zA-Z0-9_]{3,30}/g) || []).map((mention) =>
                mention.slice(1).toLowerCase(),
              ),
            ),
          ).slice(0, 10);
      database
        .prepare(
          `UPDATE posts SET content = ?, encryption_iv = ?, hashtags = ?, mentions = ?, edited = 1, updated_at = ?
         WHERE id = ? AND author_uid = ?`,
        )
        .run(
          content,
          readString(body.encryptionIv ?? '', 8192, 'Encryption IV'),
          JSON.stringify(isEncrypted ? [] : hashtags),
          JSON.stringify(isEncrypted ? [] : mentions),
          now(),
          id,
          uid,
        );
      res.json({ ok: true });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.delete('/api/posts/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    const id = String(req.params.id);
    const post = database
      .prepare('SELECT * FROM posts WHERE id = ? AND author_uid = ?')
      .get(id, uid) as Record<string, unknown> | undefined;
    if (!post) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    withTransaction(() => {
      database.prepare('DELETE FROM posts WHERE id = ? AND author_uid = ?').run(id, uid);
      database
        .prepare(
          'UPDATE profiles SET posts_count = MAX(0, posts_count - 1), updated_at = ? WHERE uid = ?',
        )
        .run(now(), uid);
      if (typeof post.parent_post_id === 'string' && post.parent_post_id)
        database
          .prepare('UPDATE posts SET replies_count = MAX(0, replies_count - 1) WHERE id = ?')
          .run(post.parent_post_id);
      if (typeof post.repost_of_id === 'string' && post.repost_of_id)
        database
          .prepare('UPDATE posts SET reposts_count = MAX(0, reposts_count - 1) WHERE id = ?')
          .run(post.repost_of_id);
    });
    res.json({ deleted: true });
  });

  app.post('/api/posts/:id/like', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    const uid = authenticatedUid(req);
    const postId = String(req.params.id);
    try {
      const liked = readBoolean(body.liked, 'Like state');
      const post = database
        .prepare(
          `SELECT author_uid, is_encrypted, content FROM posts
         WHERE id = ? AND (visibility = 'public' OR author_uid = ?)`,
        )
        .get(postId, uid) as
        { author_uid: string; is_encrypted: number; content: string } | undefined;
      if (!post) {
        res.status(404).json({ error: 'Post not found.' });
        return;
      }
      withTransaction(() => {
        if (liked) {
          const result = database
            .prepare('INSERT OR IGNORE INTO likes (uid, post_id, created_at) VALUES (?, ?, ?)')
            .run(uid, postId, now());
          if (Number(result.changes)) {
            database
              .prepare('UPDATE posts SET likes_count = likes_count + 1 WHERE id = ?')
              .run(postId);
            createNotification(
              uid,
              post.author_uid,
              'like',
              postId,
              post.is_encrypted ? 'Encrypted post' : post.content,
            );
          }
        } else {
          const result = database
            .prepare('DELETE FROM likes WHERE uid = ? AND post_id = ?')
            .run(uid, postId);
          if (Number(result.changes))
            database
              .prepare('UPDATE posts SET likes_count = MAX(0, likes_count - 1) WHERE id = ?')
              .run(postId);
        }
      });
      res.json({ ok: true });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.post('/api/posts/:id/bookmark', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const uid = authenticatedUid(req);
      const postId = String(req.params.id);
      const bookmarked = readBoolean(body.bookmarked, 'Bookmark state');
      if (
        !database
          .prepare(
            `SELECT id FROM posts WHERE id = ? AND (visibility = 'public' OR author_uid = ?)`,
          )
          .get(postId, authenticatedUid(req))
      ) {
        res.status(404).json({ error: 'Post not found.' });
        return;
      }
      if (bookmarked)
        database
          .prepare('INSERT OR IGNORE INTO bookmarks (uid, post_id, created_at) VALUES (?, ?, ?)')
          .run(uid, postId, now());
      else database.prepare('DELETE FROM bookmarks WHERE uid = ? AND post_id = ?').run(uid, postId);
      res.json({ ok: true });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.post('/api/follows/:targetUid', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const uid = authenticatedUid(req);
      const targetUid = requireSafeId(req.params.targetUid);
      const following = readBoolean(body.following, 'Follow state');
      if (uid === targetUid)
        throw new RequestValidationError('You cannot follow your own account.');
      if (!database.prepare('SELECT uid FROM profiles WHERE uid = ?').get(targetUid)) {
        res.status(404).json({ error: 'Profile not found.' });
        return;
      }
      withTransaction(() => {
        if (following) {
          const result = database
            .prepare(
              'INSERT OR IGNORE INTO follows (follower_uid, following_uid, created_at) VALUES (?, ?, ?)',
            )
            .run(uid, targetUid, now());
          if (Number(result.changes)) {
            database
              .prepare('UPDATE profiles SET following_count = following_count + 1 WHERE uid = ?')
              .run(uid);
            database
              .prepare('UPDATE profiles SET followers_count = followers_count + 1 WHERE uid = ?')
              .run(targetUid);
            createNotification(uid, targetUid, 'follow');
          }
        } else {
          const result = database
            .prepare('DELETE FROM follows WHERE follower_uid = ? AND following_uid = ?')
            .run(uid, targetUid);
          if (Number(result.changes)) {
            database
              .prepare(
                'UPDATE profiles SET following_count = MAX(0, following_count - 1) WHERE uid = ?',
              )
              .run(uid);
            database
              .prepare(
                'UPDATE profiles SET followers_count = MAX(0, followers_count - 1) WHERE uid = ?',
              )
              .run(targetUid);
          }
        }
      });
      res.json({ ok: true });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.get('/api/conversations/:id/messages', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    const convId = String(req.params.id);
    const conversation = database
      .prepare('SELECT * FROM conversations WHERE id = ?')
      .get(convId) as { participant_a: string; participant_b: string } | undefined;
    if (
      !conversation ||
      (conversation.participant_a !== uid && conversation.participant_b !== uid)
    ) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const rows = database
      .prepare('SELECT * FROM messages WHERE conv_id = ? ORDER BY created_at ASC LIMIT 1000')
      .all(convId) as Record<string, unknown>[];
    res.json({
      messages: rows.map((row) => ({
        id: row.id,
        convId: row.conv_id,
        senderUid: row.sender_uid,
        recipientUid: row.recipient_uid,
        ciphertext: row.ciphertext,
        iv: row.iv,
        mediaUrl: storedMediaUrl(row.sender_uid, row.media_url),
        mediaType: row.media_type,
        mediaName: row.media_name,
        mediaIv: row.media_iv,
        createdAt: row.created_at,
      })),
    });
  });

  app.post(
    '/api/conversations/:peerUid/messages',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const body = requireObjectBody(req, res);
      if (!body) return;
      try {
        const senderUid = authenticatedUid(req);
        const recipientUid = requireSafeId(req.params.peerUid);
        if (recipientUid === senderUid)
          throw new RequestValidationError('Cannot start a conversation with yourself.');
        const ciphertext = readString(body.ciphertext, 8192, 'Encrypted message', true);
        const iv = readString(body.iv, 8192, 'Message IV', true);
        const sender = database.prepare('SELECT uid FROM profiles WHERE uid = ?').get(senderUid);
        const recipient = database
          .prepare('SELECT uid FROM profiles WHERE uid = ?')
          .get(recipientUid);
        if (!sender || !recipient) {
          res.status(404).json({ error: 'Profile not found.' });
          return;
        }
        const [participantA, participantB] =
          senderUid < recipientUid ? [senderUid, recipientUid] : [recipientUid, senderUid];
        const convId = `${participantA}_${participantB}`;
        const mediaType = readString(body.mediaType ?? 'none', 16, 'Media type');
        if (!['none', 'image', 'audio', 'video'].includes(mediaType))
          throw new RequestValidationError('Media type is invalid.');
        const messageId = crypto.randomUUID().replace(/-/g, '');
        const timestamp = now();
        withTransaction(() => {
          database
            .prepare(
              `INSERT INTO conversations (id, participant_a, participant_b, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`,
            )
            .run(convId, participantA, participantB, timestamp, timestamp);
          database
            .prepare(
              `INSERT INTO messages
            (id, conv_id, sender_uid, recipient_uid, ciphertext, iv, media_url, media_type, media_name, media_iv, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              messageId,
              convId,
              senderUid,
              recipientUid,
              ciphertext,
              iv,
              readAttachmentUrl(senderUid, body.mediaUrl, mediaType, true),
              mediaType,
              readString(body.mediaName ?? '', 120, 'Media name'),
              readString(body.mediaIv ?? '', 128, 'Media IV'),
              timestamp,
            );
          database
            .prepare(
              `UPDATE conversations SET last_message_ciphertext = ?, last_message_iv = ?, last_sender_uid = ?, updated_at = ? WHERE id = ?`,
            )
            .run(ciphertext, iv, senderUid, timestamp, convId);
          createNotification(senderUid, recipientUid, 'dm');
        });
        res.status(201).json({ id: messageId, convId });
      } catch (error) {
        handleValidationError(res, error);
      }
    },
  );

  app.delete(
    '/api/conversations/:convId/messages/:messageId',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = authenticatedUid(req);
      const convId = String(req.params.convId);
      const deleted = withTransaction(() => {
        const result = database
          .prepare('DELETE FROM messages WHERE conv_id = ? AND id = ? AND sender_uid = ?')
          .run(convId, String(req.params.messageId), uid);
        if (!result.changes) return false;
        const latest = database
          .prepare(
            `SELECT ciphertext, iv, sender_uid, created_at FROM messages
           WHERE conv_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get(convId);
        database
          .prepare(
            `UPDATE conversations SET last_message_ciphertext = ?, last_message_iv = ?,
           last_sender_uid = ?, updated_at = ? WHERE id = ?`,
          )
          .run(
            latest?.ciphertext ?? '',
            latest?.iv ?? '',
            latest?.sender_uid ?? '',
            latest?.created_at ?? now(),
            convId,
          );
        return true;
      });
      if (!deleted) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      res.json({ deleted: true });
    },
  );

  app.patch('/api/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
    database
      .prepare('UPDATE notifications SET is_read = 1 WHERE recipient_uid = ?')
      .run(authenticatedUid(req));
    res.json({ ok: true });
  });

  app.patch('/api/notifications/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      if (readBoolean(body.read, 'Read state') !== true)
        throw new RequestValidationError('Invalid read state.');
      database
        .prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_uid = ?')
        .run(String(req.params.id), authenticatedUid(req));
      res.json({ ok: true });
    } catch (error) {
      handleValidationError(res, error);
    }
  });

  app.get('/api/account/export', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    const posts = database
      .prepare('SELECT * FROM posts WHERE author_uid = ? ORDER BY created_at DESC')
      .all(uid) as Record<string, unknown>[];
    const bookmarks = database
      .prepare('SELECT post_id, created_at FROM bookmarks WHERE uid = ?')
      .all(uid);
    const conversations = database
      .prepare('SELECT * FROM conversations WHERE participant_a = ? OR participant_b = ?')
      .all(uid, uid) as {
      id: string;
      participant_a: string;
      participant_b: string;
    }[];
    const directMessages = conversations.map((conversation) => {
      const rows = database
        .prepare('SELECT * FROM messages WHERE conv_id = ? ORDER BY created_at ASC')
        .all(conversation.id) as Record<string, unknown>[];
      const peerUid =
        conversation.participant_a === uid
          ? conversation.participant_b
          : conversation.participant_a;
      const peer = getProfile(peerUid);
      return {
        conversationId: conversation.id,
        peerHandle: peer?.handle || peerUid,
        messages: rows.map((message) => ({
          id: message.id,
          senderUid: message.sender_uid,
          recipientUid: message.recipient_uid,
          ciphertext: message.ciphertext,
          iv: message.iv,
          mediaUrl: storedMediaUrl(message.sender_uid, message.media_url),
          mediaType: message.media_type,
          createdAt: message.created_at,
        })),
      };
    });
    res.json({ posts: posts.map(postFromRow), bookmarks, directMessages });
  });

  app.delete('/api/account', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    const mediaDir = getUserMediaDir(uid);
    const stagedMediaDir = path.join(UPLOADS_ROOT, `.deleting-${crypto.randomUUID()}`);
    const hasMedia = fs.existsSync(mediaDir);
    if (hasMedia) fs.renameSync(mediaDir, stagedMediaDir);

    try {
      withTransaction(() => database.prepare('DELETE FROM accounts WHERE uid = ?').run(uid));
    } catch (error) {
      if (hasMedia) {
        try {
          fs.renameSync(stagedMediaDir, mediaDir);
        } catch (restoreError) {
          console.error(
            'Account media restoration failed:',
            restoreError instanceof Error ? restoreError.name : 'Unknown error',
          );
          res.status(500).json({
            error: 'Account deletion failed and media restoration could not be completed.',
          });
          return;
        }
      }
      handleValidationError(res, error);
      return;
    }

    revokeSession(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );

    if (hasMedia) {
      try {
        fs.rmSync(stagedMediaDir, { recursive: true, force: true });
      } catch (error) {
        console.error(
          'Account media cleanup failed after account deletion:',
          error instanceof Error ? error.name : 'Unknown error',
        );
        res.status(500).json({
          error: 'Account was deleted, but its media cleanup did not complete.',
        });
        return;
      }
    }

    res.json({ deleted: true });
  });

  app.post(
    '/api/media',
    requireAuth,
    (req, res, next) => {
      if (activeUploads >= 4) {
        res.status(429).json({ error: 'Too many active uploads. Please try again later.' });
        return;
      }
      activeUploads++;
      express.raw({ type: '*/*', limit: '26mb', inflate: false })(req, res, (error?: unknown) => {
        activeUploads--;
        next(error);
      });
    },
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const rawMime = String(req.headers['x-mime-type'] || req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const rule = Object.hasOwn(ALLOWED_MIMES, rawMime) ? ALLOWED_MIMES[rawMime] : undefined;
      if (!rule) {
        res.status(400).json({ error: 'Unsupported media format.' });
        return;
      }
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buffer.length) {
        res.status(400).json({ error: 'Empty media payload.' });
        return;
      }
      if (buffer.length > rule.maxBytes) {
        res.status(413).json({
          error: `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit.`,
        });
        return;
      }
      const uid = authenticatedUid(req);
      const fileId = crypto.randomUUID().replace(/-/g, '');
      const userDir = getUserMediaDir(uid);
      fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
      const filePath = safeMediaPath(uid, fileId);
      const metaPath = safeMediaPath(uid, `${fileId}_meta`);
      if (!filePath || !metaPath) {
        res.status(400).json({ error: 'Invalid media path.' });
        return;
      }
      fs.writeFileSync(filePath, buffer, { flag: 'wx', mode: 0o600 });
      try {
        fs.writeFileSync(metaPath, JSON.stringify({ mimeType: rawMime, size: buffer.length }), {
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        fs.rmSync(filePath, { force: true });
        throw error;
      }
      res
        .status(201)
        .json({ url: `/api/media/${uid}/${fileId}`, size: buffer.length, mimeType: rawMime });
    },
  );

  app.get('/api/media/:uid/:fileId', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = String(req.params.uid);
    const fileId = String(req.params.fileId);
    const filePath = safeMediaPath(uid, fileId);
    const metaPath = safeMediaPath(uid, `${fileId}_meta`);
    if (
      !MEDIA_FILE_ID_RE.test(fileId) ||
      !filePath ||
      !metaPath ||
      !fs.existsSync(filePath) ||
      !fs.existsSync(metaPath)
    ) {
      res.status(404).json({ error: 'Media not found.' });
      return;
    }
    const metadata = readMediaMetadata(uid, fileId);
    if (
      !metadata ||
      !canReadMedia(
        authenticatedUid(req),
        uid,
        `/api/media/${uid}/${fileId}`,
        metadata.category === 'encrypted',
      )
    ) {
      res.status(404).json({ error: 'Media not found.' });
      return;
    }
    res.setHeader('Content-Type', metadata.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath, { cacheControl: false }, (error) => {
      if (!error) return;
      if (res.headersSent) res.destroy(error);
      else res.status(404).json({ error: 'Media not found.' });
    });
  });

  app.delete('/api/media/:uid/:fileId', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    if (String(req.params.uid) !== uid) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const filePath = safeMediaPath(uid, String(req.params.fileId));
    const metaPath = safeMediaPath(uid, `${String(req.params.fileId)}_meta`);
    if (!MEDIA_FILE_ID_RE.test(String(req.params.fileId)) || !filePath || !metaPath) {
      res.status(400).json({ error: 'Invalid media path.' });
      return;
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
    res.json({ deleted: true });
  });

  app.delete('/api/account-media', requireAuth, (req: AuthenticatedRequest, res) => {
    fs.rmSync(getUserMediaDir(authenticatedUid(req)), { recursive: true, force: true });
    res.json({ purged: true });
  });

  app.post('/api/link-metadata', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = requireObjectBody(req, res);
    if (!body) return;

    if (activePreviews >= 8) {
      res.status(429).json({ error: 'Too many active link previews. Please try again later.' });
      return;
    }
    activePreviews++;
    try {
      const url = readString(body.url ?? '', 2048, 'URL', true);
      const parsedUrl = parseHttpUrl(url);
      if (!parsedUrl) throw new RequestValidationError('URL must use HTTP or HTTPS.');
      const page = await fetchLinkPage(parsedUrl);
      const html = page.html;
      const titleMatch = html.match(/<title[^<>]*>([^<]+)<\/title>/i);
      const descMatch =
        html.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i) ||
        html.match(/<meta\s+property=["']og:description["']\s+content=["']([^"']+)["']/i);
      const imageMatch =
        html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i) ||
        html.match(/<meta\s+name=["']image["']\s+content=["']([^"']+)["']/i);

      let image = '';
      if (imageMatch?.[1]) {
        try {
          image = parseHttpUrl(new URL(imageMatch[1], page.url).href)?.href.slice(0, 2048) || '';
        } catch {
          image = '';
        }
      }
      res.json({
        url,
        title: titleMatch?.[1]?.slice(0, 200) || parsedUrl.hostname,
        description: descMatch?.[1]?.slice(0, 300) || '',
        image,
      });
    } catch (error) {
      if (error instanceof LinkFetchError) res.status(400).json({ error: error.message });
      else handleValidationError(res, error);
    } finally {
      activePreviews--;
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });
  app.use('/api', (error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 500;
    if (status === 400 || status === 413 || status === 415) {
      res.status(status).json({ error: 'Invalid or unsupported request body.' });
      return;
    }
    console.error('API request failed.');
    res.status(500).json({ error: 'The request could not be completed.' });
  });
  return app;
}

export function createHttpServer(app: ReturnType<typeof createApp>) {
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  type AuthenticatedWebSocket = WebSocket & { accountUid: string; sessionToken: string };
  const socketsByUid = new Map<string, Set<AuthenticatedWebSocket>>();

  const isActive = (ws: AuthenticatedWebSocket) => {
    if (ws.readyState !== WebSocket.OPEN) return false;
    if (getSession(ws.sessionToken)?.uid === ws.accountUid) return true;
    ws.terminate();
    return false;
  };
  const send = (ws: AuthenticatedWebSocket, payload: string) => {
    if (!isActive(ws)) return;
    if (ws.bufferedAmount > 256 * 1024) ws.terminate();
    else ws.send(payload);
  };
  const sweep = setInterval(() => {
    for (const clients of socketsByUid.values()) {
      for (const client of clients) isActive(client);
    }
  }, 30_000);
  sweep.unref();
  server.on('close', () => clearInterval(sweep));

  const broadcastPresence = () => {
    const payload = JSON.stringify({
      type: 'presence',
      onlineUids: Array.from(socketsByUid)
        .filter(([, clients]) => [...clients].some(isActive))
        .map(([uid]) => uid),
    });
    for (const clients of socketsByUid.values()) {
      for (const client of clients) send(client, payload);
    }
  };

  const sendToUser = (uid: string, data: Record<string, unknown>) => {
    const clients = socketsByUid.get(uid);
    if (!clients) return;
    const payload = JSON.stringify(data);
    for (const client of clients) send(client, payload);
  };

  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws') {
      socket.destroy();
      return;
    }
    const token = parseCookies(request.headers.cookie).get(SESSION_COOKIE);
    const account = getSession(token);
    const origin = request.headers.origin;
    const expectedOrigin = configuredOrigin(request.headers.host);
    if (!token || !account || !expectedOrigin || (origin && origin !== expectedOrigin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if ((socketsByUid.get(account.uid)?.size ?? 0) >= 8 || wss.clients.size >= 512) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(Object.assign(ws, { accountUid: account.uid, sessionToken: token }));
    });
  });

  function handleConnection(ws: AuthenticatedWebSocket) {
    const uid = ws.accountUid;
    ws.on('error', () => ws.terminate());
    let messageCount = 0;
    let intervalStart = now();
    let clients = socketsByUid.get(uid);
    if (!clients) {
      clients = new Set<AuthenticatedWebSocket>();
      socketsByUid.set(uid, clients);
    }
    clients.add(ws);
    broadcastPresence();

    ws.on('message', (raw) => {
      if (!isActive(ws)) return;
      const currentTime = now();
      if (currentTime - intervalStart > 10_000) {
        intervalStart = currentTime;
        messageCount = 0;
      }
      if (++messageCount > 60) {
        ws.close(1008, 'Rate limit exceeded');
        return;
      }
      try {
        const message = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (
          message.type === 'typing' &&
          typeof message.recipientUid === 'string' &&
          typeof message.convId === 'string'
        ) {
          const conversation = database
            .prepare('SELECT participant_a, participant_b FROM conversations WHERE id = ?')
            .get(message.convId) as { participant_a: string; participant_b: string } | undefined;
          if (
            !conversation ||
            ![conversation.participant_a, conversation.participant_b].includes(uid)
          )
            return;
          const recipientUid =
            conversation.participant_a === uid
              ? conversation.participant_b
              : conversation.participant_a;
          if (message.recipientUid !== recipientUid) return;
          sendToUser(recipientUid, {
            type: 'typing',
            convId: message.convId,
            senderUid: uid,
            isTyping: message.isTyping === true,
          });
        } else if (
          message.type === 'notify' &&
          typeof message.recipientUid === 'string' &&
          typeof message.notifType === 'string'
        ) {
          const recentNotification = database
            .prepare(
              `SELECT snippet FROM notifications
             WHERE actor_uid = ? AND recipient_uid = ? AND type = ? AND created_at >= ?
             ORDER BY created_at DESC LIMIT 1`,
            )
            .get(uid, message.recipientUid, message.notifType, now() - 30_000) as
            { snippet: string } | undefined;
          if (!recentNotification) return;
          const profile = getProfile(uid);
          sendToUser(message.recipientUid, {
            type: 'notify',
            actorName: profile?.displayName || 'Someone',
            notifType: message.notifType,
            snippet:
              message.notifType === 'dm'
                ? 'New encrypted direct message'
                : recentNotification.snippet,
          });
        }
      } catch {
        ws.close(1007, 'Malformed packet');
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      if (clients.size === 0) socketsByUid.delete(uid);
      broadcastPresence();
    });
  }
  return server;
}

async function startServer() {
  const app = createApp();
  const server = createHttpServer(app);
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false, dotfiles: 'deny' }));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== 'true' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const host = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
  server.listen(PORT, host, () => {
    console.log(`Kestrel server listening on http://${host}:${PORT}`);
  });
}

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((error: unknown) => {
    console.error('Failed to start Kestrel server:', error);
    process.exitCode = 1;
  });
}
