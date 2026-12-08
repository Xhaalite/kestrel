import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createHybridContentKey,
  decryptEncryptedPayload,
  generateHybridIdentityKeyPair,
  migrateLegacyPrivateKey,
  replacePayloadIv,
  serializePayloadIv,
  serializePublicIdentity,
  unwrapHybridPrivateKeyWithPassphrase,
  wrapHybridPrivateKeyWithPassphrase,
} from '../src/lib/hybridCrypto.ts';
import {
  decryptBinary,
  derivePersonalAesKey,
  encryptBinary,
  encryptText,
  generateIdentityKeyPair,
} from '../src/lib/crypto.ts';
import {
  assertRecipientKeyVerified,
  getRecipientKeyVerification,
  verifyAndPinRecipientKey,
} from '../src/lib/keyVerification.ts';

test('hybrid envelopes decrypt for both participants and reject tampering', async () => {
  const alice = await generateHybridIdentityKeyPair();
  const bob = await generateHybridIdentityKeyPair();
  const senderPublicKey = serializePublicIdentity(alice.privateKey);
  assert.equal(senderPublicKey, alice.publicKeyJwk);
  assert.ok(!senderPublicKey.includes(alice.privateKey.active.privateKey));
  const payload = await createHybridContentKey([
    { uid: 'alice', publicKeyJwk: senderPublicKey },
    { uid: 'bob', publicKeyJwk: bob.publicKeyJwk },
  ]);
  const encrypted = await encryptText(payload.key, 'hybrid secret');
  const iv = serializePayloadIv(encrypted.iv, payload.recipients);

  const wrappedVault = await wrapHybridPrivateKeyWithPassphrase(bob.privateKey, 'vault passphrase');
  const bobKey = await unwrapHybridPrivateKeyWithPassphrase(
    wrappedVault.encryptedPrivateKey,
    wrappedVault.keySalt,
    wrappedVault.keyIv,
    'vault passphrase',
  );
  const forBob = await decryptEncryptedPayload(
    bobKey,
    'bob',
    alice.publicKeyJwk,
    encrypted.ciphertext,
    iv,
  );
  assert.equal(forBob.plaintext, 'hybrid secret');
  const media = new Uint8Array([1, 2, 3, 4]).buffer;
  const encryptedMedia = await encryptBinary(payload.key, media);
  const decryptedMedia = await decryptBinary(
    forBob.key,
    encryptedMedia.encryptedBuffer,
    encryptedMedia.iv,
  );
  assert.deepEqual(new Uint8Array(decryptedMedia), new Uint8Array(media));

  const forAlice = await decryptEncryptedPayload(
    alice.privateKey,
    'alice',
    bob.publicKeyJwk,
    encrypted.ciphertext,
    iv,
  );
  assert.equal(forAlice.plaintext, 'hybrid secret');

  const edited = await encryptText(payload.key, 'edited hybrid secret');
  const editedIv = replacePayloadIv(iv, edited.iv);
  const afterEdit = await decryptEncryptedPayload(
    bobKey,
    'bob',
    alice.publicKeyJwk,
    edited.ciphertext,
    editedIv,
  );
  assert.equal(afterEdit.plaintext, 'edited hybrid secret');

  const tampered = JSON.parse(iv) as { recipients: Record<string, { wrappedKey: string }> };
  tampered.recipients.bob.wrappedKey = `${tampered.recipients.bob.wrappedKey.slice(0, -4)}AAAA`;
  await assert.rejects(
    decryptEncryptedPayload(
      bobKey,
      'bob',
      alice.publicKeyJwk,
      encrypted.ciphertext,
      JSON.stringify(tampered),
    ),
  );
});

test('rekeyed identity retains access to legacy P-256 ciphertext', async () => {
  const legacy = await generateIdentityKeyPair();
  const legacyPrivateJwk = await crypto.subtle.exportKey('jwk', legacy.privateKey);
  const legacyIdentity = await migrateLegacyPrivateKey(legacyPrivateJwk, legacy.publicKeyJwk);
  const legacyKey = await derivePersonalAesKey(legacy.privateKey, legacy.publicKeyJwk);
  const encrypted = await encryptText(legacyKey, 'old private note');

  const rekeyed = await generateHybridIdentityKeyPair([legacyIdentity.active]);
  const decrypted = await decryptEncryptedPayload(
    rekeyed.privateKey,
    'alice',
    rekeyed.publicKeyJwk,
    encrypted.ciphertext,
    encrypted.iv,
  );
  assert.equal(decrypted.plaintext, 'old private note');
});

test('recipient keys must match a fingerprint verified out of band', async () => {
  const recipient = await generateHybridIdentityKeyPair();
  const substituted = await generateHybridIdentityKeyPair();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };

  await assert.rejects(
    assertRecipientKeyVerified('bob', recipient.publicKeyJwk, storage),
    /not verified/,
  );
  await assert.rejects(
    verifyAndPinRecipientKey('bob', recipient.publicKeyJwk, substituted.keyFingerprint, storage),
    /does not match/,
  );

  await verifyAndPinRecipientKey(
    'bob',
    recipient.publicKeyJwk,
    recipient.keyFingerprint.toLowerCase().replaceAll(' ', ''),
    storage,
  );
  assert.deepEqual(await getRecipientKeyVerification('bob', recipient.publicKeyJwk, storage), {
    fingerprint: recipient.keyFingerprint,
    verified: true,
  });
  await assert.rejects(
    assertRecipientKeyVerified('bob', substituted.publicKeyJwk, storage),
    /not verified/,
  );
});
