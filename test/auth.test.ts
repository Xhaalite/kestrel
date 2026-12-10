import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const temporaryDirectory = fs.mkdtempSync(path.join(tmpdir(), 'kestrel-api-'));
const originalDirectory = process.cwd();
process.chdir(temporaryDirectory);
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'test.sqlite');

const { createApp, createHttpServer } = await import('../server.ts');
const { database } = await import('../server/database.ts');
const app = createApp();
let server: Server;
let origin = '';
let baseUrl = '';

before(async () => {
  await new Promise<void>((resolve, reject) => {
    server = createHttpServer(app).listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      origin = `http://127.0.0.1:${address.port}`;
      baseUrl = origin;
      resolve();
    });
    server.once('error', reject);
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  database.close();
  process.chdir(originalDirectory);
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

async function request(
  route: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    requestOrigin?: string;
  } = {},
): Promise<Response> {
  const headers = new Headers();
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.requestOrigin !== null) headers.set('Origin', options.requestOrigin || origin);
  if (options.cookie) headers.set('Cookie', options.cookie);
  return fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function uploadImage(cookie: string, name: string, mime = 'image/png'): Promise<string> {
  const response = await fetch(`${baseUrl}/api/media`, {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': mime,
      'X-Mime-Type': mime,
      'X-File-Name': encodeURIComponent(name),
    },
    body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  });
  if (response.status !== 201) throw new Error(await response.text());
  const result = await json<{ url: string }>(response);
  return result.url;
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function register(email: string): Promise<{ cookie: string; uid: string }> {
  const previousEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  let response: Response;
  try {
    response = await request('/api/auth/register', {
      method: 'POST',
      body: { email, password: `Test-passphrase-${randomUUID()}-Long` },
    });
  } finally {
    process.env.NODE_ENV = previousEnvironment;
  }
  assert.equal(response.status, 201);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie?.includes('HttpOnly'));
  assert.ok(cookie?.includes('SameSite=Lax'));
  assert.ok(cookie?.includes('Secure'));
  const sessionCookie = cookie?.split(';', 1)[0];
  assert.ok(sessionCookie);
  const body = await json<{ user: { uid: string; email: string } }>(response);
  assert.equal(body.user.email, email.toLowerCase());
  return { cookie: sessionCookie, uid: body.user.uid };
}

async function createProfile(cookie: string, handle: string): Promise<void> {
  const response = await request('/api/account/profile', {
    method: 'POST',
    cookie,
    body: {
      handle,
      displayName: handle,
      publicKeyJwk: '{"kty":"EC","crv":"P-256"}',
      keyFingerprint: `fingerprint-${handle}`,
      encryptedPrivateKey: 'ciphertext',
      keySalt: 'salt',
      keyIv: 'iv',
      theme: 'dark',
    },
  });
  assert.equal(response.status, 201, await response.text());
}

test('email/password sessions enforce access boundaries across social data', async () => {
  assert.equal((await request('/api/health')).status, 200);
  assert.equal((await request('/api/state')).status, 401);
  assert.equal((await request('/api/vault')).status, 401);
  assert.equal((await request('/api/auth/register', { method: 'POST', body: {} })).status, 400);
  assert.equal(
    (
      await request('/api/auth/register', {
        method: 'POST',
        body: { email: 'short@example.test', password: 'short' },
      })
    ).status,
    400,
  );

  const alice = await register('Alice@example.test');
  const storedSession = database
    .prepare('SELECT token_hash FROM sessions WHERE account_uid = ?')
    .get(alice.uid) as { token_hash: string } | undefined;
  assert.ok(storedSession);
  assert.match(storedSession.token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(storedSession.token_hash, alice.cookie.split('=')[1]);
  const aliceState = await request('/api/state', { cookie: alice.cookie });
  assert.equal((await json<{ profile: null }>(aliceState)).profile, null);

  const duplicate = await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'alice@EXAMPLE.test', password: 'Another-Long-Test-Password-123' },
  });
  assert.equal(duplicate.status, 409);

  const invalidLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@example.test', password: 'wrong-password' },
  });
  assert.equal(invalidLogin.status, 401);
  assert.equal((await json<{ error: string }>(invalidLogin)).error, 'Invalid email or password.');

  const forgedOrigin = await request('/api/account/profile', {
    method: 'POST',
    cookie: alice.cookie,
    requestOrigin: 'https://attacker.example',
    body: {},
  });
  assert.equal(forgedOrigin.status, 403);

  await createProfile(alice.cookie, 'alice');
  const avatar = await uploadImage(alice.cookie, 'avatar.png');
  const banner = await uploadImage(alice.cookie, 'banner.png');
  const updatedProfile = await request('/api/account/profile', {
    method: 'PUT',
    cookie: alice.cookie,
    body: {
      displayName: 'Alice',
      handle: 'alice',
      bio: 'A story-world builder.',
      avatarUrl: avatar,
      bannerUrl: banner,
      isDiscoverable: true,
    },
  });
  assert.equal(updatedProfile.status, 200);
  const profileMedia = await json<{
    profile: { bio: string; avatarUrl: string; bannerUrl: string };
  }>(updatedProfile);
  assert.equal(profileMedia.profile.bio, 'A story-world builder.');
  assert.equal(profileMedia.profile.avatarUrl, avatar);
  assert.equal(profileMedia.profile.bannerUrl, banner);
  assert.equal(
    (
      await request('/api/account/profile', {
        method: 'PUT',
        cookie: alice.cookie,
        body: {
          displayName: 'Alice',
          handle: 'alice',
          bio: 'A story-world builder.',
          avatarUrl: 'https://attacker.example/avatar.png',
          bannerUrl: banner,
          isDiscoverable: true,
        },
      })
    ).status,
    400,
  );

  const imageResponse = await request(avatar, { cookie: alice.cookie });
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(imageResponse.headers.get('content-type'), 'image/png');
  assert.equal(imageResponse.headers.get('cache-control'), 'no-store');
  assert.equal((await request(avatar)).status, 401);

  const aliceProfileState = await json<{
    profile: { uid: string; email?: string; bio: string; avatarUrl: string; bannerUrl: string };
    vault: { email: string; theme: string };
  }>(await request('/api/state', { cookie: alice.cookie }));
  assert.equal(aliceProfileState.profile.uid, alice.uid);
  assert.equal(aliceProfileState.profile.bio, 'A story-world builder.');
  assert.equal(aliceProfileState.profile.avatarUrl, avatar);
  assert.equal(aliceProfileState.profile.bannerUrl, banner);
  assert.equal(aliceProfileState.vault.email, 'alice@example.test');
  assert.equal(aliceProfileState.vault.theme, 'dark');

  const oversizedPost = await request('/api/posts', {
    method: 'POST',
    cookie: alice.cookie,
    body: { content: 'x'.repeat(281), isEncrypted: false },
  });
  assert.equal(oversizedPost.status, 400);

  for (const metadata of [
    { url: 'javascript:alert(1)', title: 'test', description: '', image: '' },
    { url: 'https://example.com', title: 'test', description: '', image: 'data:text/html,test' },
    { url: 'https://example.com', title: {}, description: '', image: '' },
  ]) {
    assert.equal(
      (
        await request('/api/posts', {
          method: 'POST',
          cookie: alice.cookie,
          body: { content: 'preview', isEncrypted: false, linkMetadata: JSON.stringify(metadata) },
        })
      ).status,
      400,
    );
  }
  for (const url of [
    'http://127.0.0.2/',
    'http://2130706433/',
    'http://10.0.0.1/',
    'http://169.254.169.254/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    assert.equal(
      (
        await request('/api/link-metadata', {
          method: 'POST',
          cookie: alice.cookie,
          body: { url },
        })
      ).status,
      400,
      url,
    );
  }

  const publicPost = await request('/api/posts', {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      content: 'Hello #Kestrel',
      isEncrypted: false,
      hashtags: ['forged'],
      mentions: ['forged'],
      linkMetadata: JSON.stringify({
        url: 'https://example.com/',
        title: 'Example',
        description: '',
        image: '',
      }),
    },
  });
  assert.equal(publicPost.status, 201);
  const { id: publicPostId } = await json<{ id: string }>(publicPost);
  const stateWithPreview = await json<{
    posts: { id: string; linkMetadata: { url: string } | null }[];
  }>(await request('/api/state', { cookie: alice.cookie }));
  assert.equal(
    stateWithPreview.posts.find((post) => post.id === publicPostId)?.linkMetadata?.url,
    'https://example.com/',
  );
  database
    .prepare('UPDATE posts SET link_metadata = ? WHERE id = ?')
    .run(
      JSON.stringify({ url: 'javascript:alert(1)', title: 'test', description: '', image: '' }),
      publicPostId,
    );

  const privateAttachment = await uploadImage(
    alice.cookie,
    'private.bin',
    'application/octet-stream',
  );
  const privatePost = await request('/api/posts', {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      content: 'encrypted payload',
      isEncrypted: true,
      encryptionIv: '0123456789abcdef',
      mediaUrl: privateAttachment,
      mediaType: 'image',
      mediaIv: 'iv',
    },
  });
  assert.equal(privatePost.status, 201);
  const { id: privatePostId } = await json<{ id: string }>(privatePost);
  assert.equal(
    (
      await request(`/api/posts/${privatePostId}`, {
        method: 'PUT',
        cookie: alice.cookie,
        body: { content: 'plaintext replacement', isEncrypted: false },
      })
    ).status,
    400,
  );

  const bob = await register('bob@example.test');
  await createProfile(bob.cookie, 'bob');
  assert.equal((await request(privateAttachment, { cookie: alice.cookie })).status, 200);
  assert.equal((await request(privateAttachment, { cookie: bob.cookie })).status, 404);
  assert.equal((await request(avatar, { cookie: bob.cookie })).status, 200);
  const draftMedia = await uploadImage(alice.cookie, 'draft.png');
  assert.equal((await request(draftMedia, { cookie: bob.cookie })).status, 404);
  assert.equal(
    (
      await request('/api/posts', {
        method: 'POST',
        cookie: bob.cookie,
        body: {
          content: 'attachment test',
          isEncrypted: false,
          mediaUrl: draftMedia,
          mediaType: 'image',
        },
      })
    ).status,
    400,
  );
  const privateReply = await request('/api/posts', {
    method: 'POST',
    cookie: bob.cookie,
    body: { content: 'private reply', isEncrypted: true, parentPostId: publicPostId },
  });
  assert.equal(privateReply.status, 201);
  const { id: privateReplyId } = await json<{ id: string }>(privateReply);
  assert.equal(
    database.prepare('SELECT 1 FROM notifications WHERE post_id = ?').get(privateReplyId),
    undefined,
  );
  const bobState = await json<{
    posts: { id: string; hashtags: string[]; linkMetadata: unknown }[];
    notifications: { type: string }[];
  }>(await request('/api/state', { cookie: bob.cookie }));
  assert.ok(
    bobState.posts.some((post) => post.id === publicPostId && post.hashtags.includes('kestrel')),
  );
  assert.equal(bobState.posts.find((post) => post.id === publicPostId)?.linkMetadata, null);
  assert.ok(!bobState.posts.some((post) => post.id === privatePostId));
  assert.ok(!bobState.posts.some((post) => post.hashtags.includes('forged')));

  assert.equal(
    (
      await request(`/api/posts/${privatePostId}/like`, {
        method: 'POST',
        cookie: bob.cookie,
        body: { liked: true },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(`/api/follows/${bob.uid}`, {
        method: 'POST',
        cookie: bob.cookie,
        body: { following: true },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(`/api/follows/${alice.uid}`, {
        method: 'POST',
        cookie: bob.cookie,
        body: { following: true },
      })
    ).status,
    200,
  );

  const oversizedMessage = await request(`/api/conversations/${bob.uid}/messages`, {
    method: 'POST',
    cookie: alice.cookie,
    body: { ciphertext: 'x'.repeat(8193), iv: '123456789012' },
  });
  assert.equal(oversizedMessage.status, 400);
  const hybridEnvelope = JSON.stringify({
    version: 2,
    iv: 'abcdefghijklmnop',
    recipients: {
      [alice.uid]: {
        keyId: 'alice-key',
        capsule: 'x'.repeat(1494),
        salt: 'x'.repeat(24),
        iv: 'x'.repeat(16),
        wrappedKey: 'x'.repeat(64),
      },
      [bob.uid]: {
        keyId: 'bob-key',
        capsule: 'x'.repeat(1494),
        salt: 'x'.repeat(24),
        iv: 'x'.repeat(16),
        wrappedKey: 'x'.repeat(64),
      },
    },
  });
  assert.ok(hybridEnvelope.length > 3000);
  const attachment = await uploadImage(alice.cookie, 'encrypted.bin', 'application/octet-stream');
  assert.equal((await request(attachment, { cookie: bob.cookie })).status, 404);
  const messageResponse = await request(`/api/conversations/${bob.uid}/messages`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      ciphertext: 'encrypted message',
      iv: hybridEnvelope,
      mediaUrl: attachment,
      mediaType: 'image',
      mediaIv: 'iv',
    },
  });
  assert.equal(messageResponse.status, 201);
  const { convId, id: messageId } = await json<{ convId: string; id: string }>(messageResponse);

  const charlie = await register('charlie@example.test');
  await createProfile(charlie.cookie, 'charlie');
  assert.equal((await request(attachment, { cookie: bob.cookie })).status, 200);
  assert.equal((await request(attachment, { cookie: charlie.cookie })).status, 404);
  assert.equal(
    (await request(`/api/conversations/${convId}/messages`, { cookie: charlie.cookie })).status,
    404,
  );
  const bobMessages = await json<{ messages: { iv: string }[] }>(
    await request(`/api/conversations/${convId}/messages`, { cookie: bob.cookie }),
  );
  assert.equal(bobMessages.messages[0].iv, hybridEnvelope);
  assert.equal(
    (
      await request(`/api/conversations/${convId}/messages/${messageId}`, {
        method: 'DELETE',
        cookie: bob.cookie,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await request(`/api/conversations/${convId}/messages/${messageId}`, {
        method: 'DELETE',
        cookie: alice.cookie,
      })
    ).status,
    200,
  );
  assert.equal((await request(attachment, { cookie: bob.cookie })).status, 404);
  assert.equal(
    database
      .prepare('SELECT last_message_ciphertext AS preview FROM conversations WHERE id = ?')
      .get(convId)?.preview,
    '',
  );

  const aliceNotifications = await json<{ notifications: { id: string; actorUid: string }[] }>(
    await request('/api/state', { cookie: alice.cookie }),
  );
  assert.ok(
    aliceNotifications.notifications.some((notification) => notification.actorUid === bob.uid),
  );
  const notificationRows = database
    .prepare('SELECT id FROM notifications WHERE recipient_uid = ?')
    .all(bob.uid) as { id: string }[];
  assert.ok(notificationRows.length > 0);
  assert.equal(
    (
      await request(`/api/notifications/${notificationRows[0].id}`, {
        method: 'PATCH',
        cookie: alice.cookie,
        body: { read: true },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      database
        .prepare('SELECT is_read FROM notifications WHERE id = ?')
        .get(notificationRows[0].id) as { is_read: number }
    ).is_read,
    0,
  );

  for (let attempt = 0; attempt < 7; attempt += 1) {
    await request('/api/auth/login', {
      method: 'POST',
      body: { email: 'unknown@example.test', password: 'valid-length-test-password' },
    });
  }
  assert.equal(
    (
      await request('/api/auth/LOGIN/', {
        method: 'POST',
        body: { email: 'unknown@example.test', password: 'valid-length-test-password' },
      })
    ).status,
    429,
  );
  assert.equal(
    (await request('/api/account-media', { method: 'DELETE', cookie: alice.cookie })).status,
    200,
  );
  assert.equal((await request(avatar)).status, 401);
  const socket = new WebSocket(`${baseUrl.replace('http:', 'ws:')}/ws`, {
    headers: { Cookie: alice.cookie, Origin: origin },
  });
  try {
    await once(socket, 'open');
    assert.equal(
      (await request('/api/auth/logout', { method: 'POST', cookie: alice.cookie })).status,
      204,
    );
    const closed = once(socket, 'close', { signal: AbortSignal.timeout(3000) });
    socket.send(JSON.stringify({ type: 'typing', convId, recipientUid: bob.uid }));
    await closed;
  } finally {
    socket.terminate();
  }
  assert.equal((await request('/api/state', { cookie: alice.cookie })).status, 401);

  const rotation = {
    previousPublicKey: '{"kty":"EC","crv":"P-256"}',
    publicKeyJwk: 'replacement-key',
    keyFingerprint: 'replacement-fingerprint',
    encryptedPrivateKey: 'replacement-vault',
    keySalt: 'replacement-salt',
    keyIv: 'replacement-iv',
  };
  assert.equal(
    (
      await request('/api/account/keys', {
        method: 'PUT',
        cookie: bob.cookie,
        body: rotation,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await request('/api/account/keys', {
        method: 'PUT',
        cookie: bob.cookie,
        body: { ...rotation, encryptedPrivateKey: 'stale-vault' },
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await json<{ vault: { encryptedPrivateKey: string } }>(
        await request('/api/vault', { cookie: bob.cookie }),
      )
    ).vault.encryptedPrivateKey,
    'replacement-vault',
  );

  const bobMediaUrl = await uploadImage(bob.cookie, 'bob-private.png');
  const bobMediaFileId = bobMediaUrl.substring(bobMediaUrl.lastIndexOf('/') + 1);
  const bobMediaPath = path.join(temporaryDirectory, 'uploads', bob.uid, bobMediaFileId);
  assert.ok(fs.existsSync(bobMediaPath));

  database.exec(`
    CREATE TRIGGER reject_account_delete
    BEFORE DELETE ON accounts
    BEGIN
      SELECT RAISE(ABORT, 'simulated account deletion failure');
    END;
  `);
  try {
    const failedPurge = await request('/api/account', { method: 'DELETE', cookie: bob.cookie });
    assert.equal(failedPurge.status, 500);
    assert.equal((await request('/api/auth/session', { cookie: bob.cookie })).status, 200);
    assert.equal((await request(bobMediaUrl, { cookie: bob.cookie })).status, 200);
    assert.ok(fs.existsSync(bobMediaPath));
  } finally {
    database.exec('DROP TRIGGER reject_account_delete');
  }

  const purge = await request('/api/account', { method: 'DELETE', cookie: bob.cookie });
  assert.equal(purge.status, 200);
  assert.equal((await request('/api/auth/session', { cookie: bob.cookie })).status, 401);
  assert.equal(fs.existsSync(bobMediaPath), false);
});
