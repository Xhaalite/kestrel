import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const databasePath = path.resolve(process.env.DATABASE_PATH || 'data/kestrel.sqlite');
fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
fs.closeSync(fs.openSync(databasePath, 'a', 0o600));

export const database = new DatabaseSync(databasePath);

// Foreign keys make account deletion cascade through private and public social data.
database.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS accounts (
    uid TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_uid TEXT NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_account_idx ON sessions(account_uid);
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS profiles (
    uid TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE,
    handle TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    banner_url TEXT NOT NULL DEFAULT '',
    public_key_jwk TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    is_discoverable INTEGER NOT NULL DEFAULT 1 CHECK (is_discoverable IN (0, 1)),
    followers_count INTEGER NOT NULL DEFAULT 0 CHECK (followers_count >= 0),
    following_count INTEGER NOT NULL DEFAULT 0 CHECK (following_count >= 0),
    posts_count INTEGER NOT NULL DEFAULT 0 CHECK (posts_count >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS vaults (
    uid TEXT PRIMARY KEY REFERENCES profiles(uid) ON DELETE CASCADE,
    encrypted_private_key TEXT NOT NULL,
    key_salt TEXT NOT NULL,
    key_iv TEXT NOT NULL,
    push_enabled INTEGER NOT NULL DEFAULT 0 CHECK (push_enabled IN (0, 1)),
    theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'system')),
    updated_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    author_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    author_handle TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_avatar TEXT NOT NULL,
    content TEXT NOT NULL,
    encryption_iv TEXT NOT NULL DEFAULT '',
    is_encrypted INTEGER NOT NULL DEFAULT 0 CHECK (is_encrypted IN (0, 1)),
    visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
    hashtags TEXT NOT NULL DEFAULT '[]',
    mentions TEXT NOT NULL DEFAULT '[]',
    link_metadata TEXT NOT NULL DEFAULT '',
    media_url TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL DEFAULT 'none',
    media_name TEXT NOT NULL DEFAULT '',
    media_iv TEXT NOT NULL DEFAULT '',
    parent_post_id TEXT NOT NULL DEFAULT '',
    repost_of_id TEXT NOT NULL DEFAULT '',
    likes_count INTEGER NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
    replies_count INTEGER NOT NULL DEFAULT 0 CHECK (replies_count >= 0),
    reposts_count INTEGER NOT NULL DEFAULT 0 CHECK (reposts_count >= 0),
    edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS posts_created_idx ON posts(created_at DESC);
  CREATE INDEX IF NOT EXISTS posts_author_idx ON posts(author_uid, created_at DESC);

  CREATE TABLE IF NOT EXISTS follows (
    follower_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    following_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (follower_uid, following_uid),
    CHECK (follower_uid <> following_uid)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS follows_target_idx ON follows(following_uid);

  CREATE TABLE IF NOT EXISTS bookmarks (
    uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (uid, post_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS likes (
    uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (uid, post_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    participant_a TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    participant_b TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    last_message_ciphertext TEXT NOT NULL DEFAULT '',
    last_message_iv TEXT NOT NULL DEFAULT '',
    last_sender_uid TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (participant_a < participant_b)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS conversations_updated_idx ON conversations(updated_at DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conv_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    recipient_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    media_url TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL DEFAULT 'none',
    media_name TEXT NOT NULL DEFAULT '',
    media_iv TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conv_id, created_at);
  CREATE INDEX IF NOT EXISTS messages_media_access_idx ON messages(media_url, sender_uid, recipient_uid)
    WHERE media_url <> '';

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    actor_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('mention', 'reply', 'like', 'repost', 'follow', 'dm')),
    post_id TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications(recipient_uid, created_at DESC);
`);

export function withTransaction<T>(operation: () => T): T {
  // IMMEDIATE reserves the write lock before multi-table counter updates begin.
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function now(): number {
  return Date.now();
}
