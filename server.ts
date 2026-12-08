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
fs.mkdirSync(UPLOADS_ROOT, { recursive: true });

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
  'application/octet-stream': { category: 'encrypted', maxBytes: 25 * 1024 * 1024 },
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

function guardOrigin(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  const origin = req.get('origin');
  if (!origin) {
    next();
    return;
  }
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    res.status(403).json({ error: 'Request origin is not allowed.' });
    return;
  }
  const expectedOrigin =
    process.env.APP_ORIGIN || `${req.secure ? 'https' : 'http'}://${req.get('host')}`;
  // Same-origin checks complement SameSite cookies for state-changing requests.
  if (originUrl.origin !== expectedOrigin) {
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
    avatarUrl: row.avatar_url,
    bannerUrl: row.banner_url,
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
  if (linkMetadataStr) {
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
    authorAvatar: row.author_avatar,
    content: row.content,
    encryptionIv: row.encryption_iv,
    isEncrypted: Boolean(row.is_encrypted),
    visibility: row.visibility,
    hashtags: JSON.parse(String(row.hashtags)),
    mentions: JSON.parse(String(row.mentions)),
    linkMetadata,
    mediaUrl: row.media_url,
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
    actorAvatar: row.actor_avatar,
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
  if (!url) return;
  const prefix = `/api/media/${uid}/`;
  const fileId = url.startsWith(prefix) ? url.slice(prefix.length) : '';
  if (!SAFE_ID_RE.test(fileId) || fileId.endsWith('_meta')) {
    throw new RequestValidationError('Profile images must be uploaded to this account first.');
  }
}

function handleValidationError(res: Response, error: unknown): void {
  if (error instanceof RequestValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  console.error('API operation failed:', error);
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
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.use(guardOrigin);
  app.use(express.json({ limit: '1mb', strict: true }));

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
      withTransaction(() => {
        database
          .prepare(
            'UPDATE profiles SET public_key_jwk = ?, key_fingerprint = ?, updated_at = ? WHERE uid = ?',
          )
          .run(publicKeyJwk, keyFingerprint, now(), uid);
        database
          .prepare(
            'UPDATE vaults SET encrypted_private_key = ?, key_salt = ?, key_iv = ?, updated_at = ? WHERE uid = ?',
          )
          .run(encryptedPrivateKey, keySalt, keyIv, now(), uid);
      });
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
            readLinkMetadata(body.linkMetadata ?? ''),
            readString(body.mediaUrl ?? '', 1000, 'Media URL'),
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
          if (parent) createNotification(uid, parent.author_uid, 'reply', id, content);
        }
        if (repostOfId) {
          database
            .prepare('UPDATE posts SET reposts_count = reposts_count + 1 WHERE id = ?')
            .run(repostOfId);
          if (original)
            createNotification(
              uid,
              original.author_uid,
              'repost',
              repostOfId,
              isEncrypted ? 'Encrypted post' : content,
            );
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
        mediaUrl: row.media_url,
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
              readString(body.mediaUrl ?? '', 1000, 'Media URL'),
              mediaType,
              readString(body.mediaName ?? '', 120, 'Media name'),
              readString(body.mediaIv ?? '', 128, 'Media IV'),
              timestamp,
            );
          database
            .prepare(
              `UPDATE conversations SET last_message_ciphertext = ?, last_message_iv = ?, last_sender_uid = ?, updated_at = ? WHERE id = ?`,
            )
            .run(ciphertext.slice(0, 2048), iv, senderUid, timestamp, convId);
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
      const result = database
        .prepare('DELETE FROM messages WHERE conv_id = ? AND id = ? AND sender_uid = ?')
        .run(String(req.params.convId), String(req.params.messageId), uid);
      if (!Number(result.changes)) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      res.json({ deleted: true });
    },
  );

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

  app.patch('/api/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
    database
      .prepare('UPDATE notifications SET is_read = 1 WHERE recipient_uid = ?')
      .run(authenticatedUid(req));
    res.json({ ok: true });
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
          mediaUrl: message.media_url,
          mediaType: message.media_type,
          createdAt: message.created_at,
        })),
      };
    });
    res.json({ posts: posts.map(postFromRow), bookmarks, directMessages });
  });

  app.delete('/api/account', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    withTransaction(() => database.prepare('DELETE FROM accounts WHERE uid = ?').run(uid));
    fs.rmSync(getUserMediaDir(uid), { recursive: true, force: true });
    revokeSession(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );
    res.json({ deleted: true });
  });

  app.post(
    '/api/media',
    requireAuth,
    express.raw({ type: '*/*', limit: '26mb' }),
    (req: AuthenticatedRequest, res) => {
      const rawMime = String(req.headers['x-mime-type'] || req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const rule = ALLOWED_MIMES[rawMime];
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
      fs.mkdirSync(userDir, { recursive: true });
      const filePath = safeMediaPath(uid, fileId);
      const metaPath = safeMediaPath(uid, `${fileId}_meta`);
      if (!filePath || !metaPath) {
        res.status(400).json({ error: 'Invalid media path.' });
        return;
      }
      fs.writeFileSync(filePath, buffer, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(metaPath, JSON.stringify({ mimeType: rawMime, size: buffer.length }), {
        flag: 'wx',
        mode: 0o600,
      });
      res
        .status(201)
        .json({ url: `/api/media/${uid}/${fileId}`, size: buffer.length, mimeType: rawMime });
    },
  );

  app.get('/api/media/:uid/:fileId', requireAuth, (req, res) => {
    const uid = String(req.params.uid);
    const fileId = String(req.params.fileId);
    const filePath = safeMediaPath(uid, fileId);
    const metaPath = safeMediaPath(uid, `${fileId}_meta`);
    if (!filePath || !metaPath || !fs.existsSync(filePath) || !fs.existsSync(metaPath)) {
      res.status(404).json({ error: 'Media not found.' });
      return;
    }
    let mimeType = 'application/octet-stream';
    try {
      const metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { mimeType?: string };
      if (metadata.mimeType && ALLOWED_MIMES[metadata.mimeType]) mimeType = metadata.mimeType;
    } catch (error) {
      console.error('Media metadata could not be read:', error);
      res.status(500).json({ error: 'Media metadata could not be read.' });
      return;
    }
    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    fs.createReadStream(filePath).pipe(res);
  });

  app.delete('/api/media/:uid/:fileId', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = authenticatedUid(req);
    if (String(req.params.uid) !== uid) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const filePath = safeMediaPath(uid, String(req.params.fileId));
    const metaPath = safeMediaPath(uid, `${String(req.params.fileId)}_meta`);
    if (!filePath || !metaPath) {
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

    try {
      const url = readString(body.url ?? '', 2048, 'URL', true);
      const parsedUrl = parseHttpUrl(url);
      if (!parsedUrl) throw new RequestValidationError('URL must use HTTP or HTTPS.');
      const page = await fetchLinkPage(parsedUrl);
      const html = page.html;
      const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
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
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const socketsByUid = new Map<string, Set<WebSocket>>();

  const broadcastPresence = () => {
    const payload = JSON.stringify({
      type: 'presence',
      onlineUids: Array.from(socketsByUid.keys()),
    });
    for (const clients of socketsByUid.values()) {
      for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  };

  const sendToUser = (uid: string, data: Record<string, unknown>) => {
    const clients = socketsByUid.get(uid);
    if (!clients) return;
    const payload = JSON.stringify(data);
    for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(payload);
  };

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const cookies = parseCookies(request.headers.cookie);
    const account = getSession(cookies.get(SESSION_COOKIE));
    const origin = request.headers.origin;
    const expectedOrigin = process.env.APP_ORIGIN || `http://${request.headers.host}`;
    let originAllowed = !origin;
    if (origin) {
      try {
        originAllowed = new URL(origin).origin === expectedOrigin;
      } catch {
        originAllowed = false;
      }
    }
    if (!account || !originAllowed) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      (ws as AuthenticatedWebSocket).accountUid = account.uid;
      wss.emit('connection', ws, request);
    });
  });

  type AuthenticatedWebSocket = WebSocket & { accountUid?: string };
  wss.on('connection', (rawSocket: WebSocket) => {
    const ws = rawSocket as AuthenticatedWebSocket;
    const uid = ws.accountUid;
    if (!uid) {
      ws.close(1008, 'Authentication required');
      return;
    }
    let authenticatedUid: string | null = uid;
    let messageCount = 0;
    let intervalStart = now();
    let clients = socketsByUid.get(uid);
    if (!clients) {
      clients = new Set<WebSocket>();
      socketsByUid.set(uid, clients);
    }
    clients.add(ws);
    broadcastPresence();

    ws.on('message', (raw) => {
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
              `SELECT id FROM notifications
             WHERE actor_uid = ? AND recipient_uid = ? AND type = ? AND created_at >= ?
             ORDER BY created_at DESC LIMIT 1`,
            )
            .get(uid, message.recipientUid, message.notifType, now() - 30_000);
          if (!recentNotification) return;
          const profile = getProfile(uid);
          sendToUser(message.recipientUid, {
            type: 'notify',
            actorName: profile?.displayName || 'Someone',
            notifType: message.notifType,
            snippet: typeof message.snippet === 'string' ? message.snippet.slice(0, 140) : '',
          });
        }
      } catch {
        ws.close(1007, 'Malformed packet');
      }
    });

    ws.on('close', () => {
      if (authenticatedUid) {
        socketsByUid.get(authenticatedUid)?.delete(ws);
        if (socketsByUid.get(authenticatedUid)?.size === 0) socketsByUid.delete(authenticatedUid);
        authenticatedUid = null;
        broadcastPresence();
      }
    });
  });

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
