const SUITE = 'ML-KEM-768+X25519';
const VAULT_KDF_ITERATIONS = 600_000;
const WRAP_INFO_PREFIX = 'kestrel-e2ee-content-key-v2';
const encoder = new TextEncoder();

async function loadHybridKem() {
  const { ml_kem768_x25519 } = await import('@noble/post-quantum/hybrid.js');
  return ml_kem768_x25519;
}

export interface IdentityKeyRecord {
  keyId: string;
  suite: 'ML-KEM-768+X25519' | 'ECDH-P-256';
  publicKey: string;
  privateKey: string;
}

export interface IdentityPrivateKey {
  version: 2;
  active: IdentityKeyRecord;
  previous: IdentityKeyRecord[];
}

interface PublicKeyRecord {
  keyId: string;
  suite: IdentityKeyRecord['suite'];
  publicKey: string;
}

interface PublicKeyBundle {
  version: 2;
  suite: typeof SUITE;
  active: PublicKeyRecord;
  previous: PublicKeyRecord[];
}

interface WrappedContentKey {
  keyId: string;
  capsule: string;
  salt: string;
  iv: string;
  wrappedKey: string;
}

interface PayloadEnvelope {
  version: 2;
  iv: string;
  recipients: Record<string, WrappedContentKey>;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function decryptText(key: CryptoKey, ciphertext: string, iv: string): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(iv)) },
    key,
    toArrayBuffer(base64ToBytes(ciphertext)),
  );
  return new TextDecoder().decode(plaintext);
}

async function computeKeyId(publicKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(publicKey));
  return Array.from(new Uint8Array(digest).subarray(0, 12))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function validateKeyRecord(value: unknown): value is PublicKeyRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<PublicKeyRecord>;
  return (
    typeof record.keyId === 'string' &&
    (record.suite === SUITE || record.suite === 'ECDH-P-256') &&
    typeof record.publicKey === 'string'
  );
}

export function isHybridIdentityPublicKey(publicKeyJson: string): boolean {
  try {
    const parsed: unknown = JSON.parse(publicKeyJson);
    if (!parsed || typeof parsed !== 'object') return false;
    const bundle = parsed as Partial<PublicKeyBundle>;
    return (
      bundle.version === 2 &&
      bundle.suite === SUITE &&
      validateKeyRecord(bundle.active) &&
      bundle.active.suite === SUITE
    );
  } catch {
    return false;
  }
}

function parsePublicKeyBundle(publicKeyJson: string): PublicKeyBundle {
  const parsed: unknown = JSON.parse(publicKeyJson);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as Partial<PublicKeyBundle>).version !== 2 ||
    (parsed as Partial<PublicKeyBundle>).suite !== SUITE
  ) {
    throw new Error('This account has not rekeyed to the hybrid E2EE standard.');
  }
  const bundle = parsed as Partial<PublicKeyBundle>;
  if (
    !validateKeyRecord(bundle.active) ||
    bundle.active.suite !== SUITE ||
    !Array.isArray(bundle.previous) ||
    !bundle.previous.every(validateKeyRecord)
  ) {
    throw new Error('The account has an invalid hybrid public key.');
  }
  return bundle as PublicKeyBundle;
}

export function serializePublicIdentity(identity: IdentityPrivateKey): string {
  return JSON.stringify({
    version: 2,
    suite: SUITE,
    active: {
      keyId: identity.active.keyId,
      suite: identity.active.suite,
      publicKey: identity.active.publicKey,
    },
    previous: identity.previous.map(({ keyId, suite, publicKey }) => ({ keyId, suite, publicKey })),
  } satisfies PublicKeyBundle);
}

export async function generateHybridIdentityKeyPair(previous: IdentityKeyRecord[] = []): Promise<{
  privateKey: IdentityPrivateKey;
  publicKeyJwk: string;
  keyFingerprint: string;
}> {
  const kem = await loadHybridKem();
  const pair = kem.keygen();
  const publicKey = bytesToBase64(pair.publicKey);
  const privateKeyBytes = bytesToBase64(pair.secretKey);
  pair.secretKey.fill(0);
  const record: IdentityKeyRecord = {
    keyId: await computeKeyId(publicKey),
    suite: SUITE,
    publicKey,
    privateKey: privateKeyBytes,
  };
  const privateKey: IdentityPrivateKey = { version: 2, active: record, previous };
  const publicKeyJwk = serializePublicIdentity(privateKey);
  const fingerprintDigest = await crypto.subtle.digest('SHA-256', encoder.encode(publicKeyJwk));
  const keyFingerprint = Array.from(new Uint8Array(fingerprintDigest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .match(/.{1,4}/g)!
    .slice(0, 8)
    .join(' ');
  return { privateKey, publicKeyJwk, keyFingerprint };
}

async function deriveVaultWrappingKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function wrapHybridPrivateKeyWithPassphrase(
  privateKey: IdentityPrivateKey,
  passphrase: string,
): Promise<{ encryptedPrivateKey: string; keySalt: string; keyIv: string }> {
  await validateIdentityPrivateKey(privateKey);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveVaultWrappingKey(passphrase, salt, VAULT_KDF_ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    encoder.encode(JSON.stringify(privateKey)),
  );
  return {
    encryptedPrivateKey: JSON.stringify({
      version: 2,
      iterations: VAULT_KDF_ITERATIONS,
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    }),
    keySalt: bytesToBase64(salt),
    keyIv: bytesToBase64(iv),
  };
}

export async function unwrapHybridPrivateKeyWithPassphrase(
  encryptedPrivateKey: string,
  keySalt: string,
  keyIv: string,
  passphrase: string,
): Promise<IdentityPrivateKey> {
  const wrapped: unknown = JSON.parse(encryptedPrivateKey);
  if (!wrapped || typeof wrapped !== 'object') throw new Error('Invalid hybrid vault data.');
  const metadata = wrapped as { version?: unknown; iterations?: unknown; ciphertext?: unknown };
  if (
    metadata.version !== 2 ||
    typeof metadata.iterations !== 'number' ||
    metadata.iterations < VAULT_KDF_ITERATIONS ||
    metadata.iterations > 2_000_000 ||
    typeof metadata.ciphertext !== 'string'
  ) {
    throw new Error('Unsupported or invalid hybrid vault data.');
  }
  const salt = base64ToBytes(keySalt);
  const iv = base64ToBytes(keyIv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid hybrid vault parameters.');
  const wrappingKey = await deriveVaultWrappingKey(passphrase, salt, metadata.iterations);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(base64ToBytes(metadata.ciphertext)),
  );
  const identity: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (!isIdentityPrivateKey(identity)) throw new Error('Invalid hybrid private key data.');
  await validateIdentityPrivateKey(identity);
  return identity;
}

function validatePrivateKeyRecord(value: unknown): value is IdentityKeyRecord {
  return (
    validateKeyRecord(value) && typeof (value as Partial<IdentityKeyRecord>).privateKey === 'string'
  );
}

export function isIdentityPrivateKey(value: unknown): value is IdentityPrivateKey {
  if (!value || typeof value !== 'object') return false;
  const identity = value as Partial<IdentityPrivateKey>;
  return (
    identity.version === 2 &&
    validatePrivateKeyRecord(identity.active) &&
    Array.isArray(identity.previous) &&
    identity.previous.every(validatePrivateKeyRecord)
  );
}

async function validateIdentityPrivateKey(identity: IdentityPrivateKey): Promise<void> {
  const kem = await loadHybridKem();
  for (const record of [identity.active, ...identity.previous]) {
    if (record.suite === SUITE) {
      const seed = base64ToBytes(record.privateKey);
      let pair: ReturnType<typeof kem.keygen> | undefined;
      try {
        pair = kem.keygen(seed);
        if (bytesToBase64(pair.publicKey) !== record.publicKey) {
          throw new Error('The hybrid private key does not match its public key.');
        }
      } finally {
        seed.fill(0);
        pair?.secretKey.fill(0);
      }
      continue;
    }
    const privateJwk = JSON.parse(record.privateKey) as JsonWebKey;
    const publicJwk = JSON.parse(record.publicKey) as JsonWebKey;
    if (
      privateJwk.kty !== 'EC' ||
      privateJwk.crv !== 'P-256' ||
      privateJwk.x !== publicJwk.x ||
      privateJwk.y !== publicJwk.y
    ) {
      throw new Error('The archived P-256 private key does not match its public key.');
    }
  }
}

export async function migrateLegacyPrivateKey(
  privateJwk: JsonWebKey,
  legacyPublicKeyJwk: string,
): Promise<IdentityPrivateKey> {
  const privateKey = JSON.stringify(privateJwk);
  const publicJwk = JSON.parse(legacyPublicKeyJwk) as JsonWebKey;
  if (
    privateJwk.kty !== 'EC' ||
    privateJwk.crv !== 'P-256' ||
    typeof privateJwk.d !== 'string' ||
    privateJwk.x !== publicJwk.x ||
    privateJwk.y !== publicJwk.y ||
    publicJwk.kty !== 'EC' ||
    publicJwk.crv !== 'P-256'
  ) {
    throw new Error('Existing P-256 identity key is invalid.');
  }
  const record: IdentityKeyRecord = {
    keyId: 'legacy-p256',
    suite: 'ECDH-P-256',
    publicKey: legacyPublicKeyJwk,
    privateKey,
  };
  return { version: 2, active: record, previous: [] };
}

function parseLegacyPublicKey(publicKeyJson: string): PublicKeyRecord | null {
  try {
    const key = JSON.parse(publicKeyJson) as JsonWebKey;
    if (
      key.kty === 'EC' &&
      key.crv === 'P-256' &&
      typeof key.x === 'string' &&
      typeof key.y === 'string'
    ) {
      return { keyId: 'legacy-p256', suite: 'ECDH-P-256', publicKey: JSON.stringify(key) };
    }
    return null;
  } catch {
    return null;
  }
}

export function publicKeyRecords(publicKeyJson: string): PublicKeyRecord[] {
  if (!isHybridIdentityPublicKey(publicKeyJson)) {
    const legacy = parseLegacyPublicKey(publicKeyJson);
    if (!legacy) throw new Error('Unsupported identity public key.');
    return [legacy];
  }
  const bundle = parsePublicKeyBundle(publicKeyJson);
  return [bundle.active, ...bundle.previous];
}

export function archiveIdentityKeys(
  identity: IdentityPrivateKey,
  oldPublicKeyJson: string,
): IdentityKeyRecord[] {
  const records = [...identity.previous, identity.active];
  const knownIds = new Set(records.map((record) => record.keyId));
  const publicRecords = publicKeyRecords(oldPublicKeyJson);
  if (publicRecords.some((record) => !knownIds.has(record.keyId))) {
    throw new Error('The unlocked vault does not contain every key associated with this profile.');
  }
  return records;
}

async function deriveContentKeyWrappingKey(
  sharedSecret: Uint8Array,
  salt: Uint8Array,
  uid: string,
  keyId: string,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', toArrayBuffer(sharedSecret), 'HKDF', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: encoder.encode(`${WRAP_INFO_PREFIX}:${uid}:${keyId}`),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function createHybridContentKey(
  recipients: Array<{ uid: string; publicKeyJwk: string }>,
): Promise<{ key: CryptoKey; recipients: Record<string, WrappedContentKey> }> {
  if (
    recipients.length === 0 ||
    new Set(recipients.map(({ uid }) => uid)).size !== recipients.length
  ) {
    throw new Error('Invalid hybrid encryption recipients.');
  }
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
  const wrapped: Record<string, WrappedContentKey> = {};
  const kem = await loadHybridKem();
  try {
    for (const recipient of recipients) {
      const active = parsePublicKeyBundle(recipient.publicKeyJwk).active;
      if (active.suite !== SUITE)
        throw new Error('This account does not have a current hybrid key.');
      const encapsulated = kem.encapsulate(base64ToBytes(active.publicKey));
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      try {
        const wrappingKey = await deriveContentKeyWrappingKey(
          encapsulated.sharedSecret,
          salt,
          recipient.uid,
          active.keyId,
        );
        const wrappedKey = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv: toArrayBuffer(iv) },
          wrappingKey,
          toArrayBuffer(keyBytes),
        );
        wrapped[recipient.uid] = {
          keyId: active.keyId,
          capsule: bytesToBase64(encapsulated.cipherText),
          salt: bytesToBase64(salt),
          iv: bytesToBase64(iv),
          wrappedKey: bytesToBase64(new Uint8Array(wrappedKey)),
        };
      } finally {
        encapsulated.sharedSecret.fill(0);
      }
    }
    return { key, recipients: wrapped };
  } finally {
    keyBytes.fill(0);
  }
}

export function serializePayloadIv(
  iv: string,
  recipients: Record<string, WrappedContentKey>,
): string {
  return JSON.stringify({ version: 2, iv, recipients } satisfies PayloadEnvelope);
}

export function replacePayloadIv(existingIv: string, newIv: string): string {
  const envelope = parsePayloadEnvelope(existingIv);
  return envelope ? JSON.stringify({ ...envelope, iv: newIv } satisfies PayloadEnvelope) : newIv;
}

function parsePayloadEnvelope(value: string): PayloadEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const envelope = parsed as Partial<PayloadEnvelope>;
    if (
      envelope.version !== 2 ||
      typeof envelope.iv !== 'string' ||
      !envelope.recipients ||
      typeof envelope.recipients !== 'object'
    ) {
      return null;
    }
    return envelope as PayloadEnvelope;
  } catch {
    return null;
  }
}

async function unwrapHybridContentKey(
  identity: IdentityPrivateKey,
  uid: string,
  envelope: PayloadEnvelope,
): Promise<CryptoKey> {
  const wrapped = envelope.recipients[uid];
  if (!wrapped) throw new Error('No encrypted content key was provided for this account.');
  const privateRecord = [identity.active, ...identity.previous].find(
    (record) => record.keyId === wrapped.keyId && record.suite === SUITE,
  );
  if (!privateRecord)
    throw new Error('This vault does not contain the key required to decrypt this message.');
  const kem = await loadHybridKem();
  const sharedSecret = kem.decapsulate(
    base64ToBytes(wrapped.capsule),
    base64ToBytes(privateRecord.privateKey),
  );
  try {
    const salt = base64ToBytes(wrapped.salt);
    const iv = base64ToBytes(wrapped.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid encrypted content key.');
    const wrappingKey = await deriveContentKeyWrappingKey(sharedSecret, salt, uid, wrapped.keyId);
    const keyBytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      wrappingKey,
      toArrayBuffer(base64ToBytes(wrapped.wrappedKey)),
    );
    return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
  } finally {
    sharedSecret.fill(0);
  }
}

async function deriveLegacyPersonalKey(
  identity: IdentityPrivateKey,
  publicKeyJson: string,
): Promise<CryptoKey> {
  const publicRecords = publicKeyRecords(publicKeyJson);
  const privateRecord = [identity.active, ...identity.previous].find(
    (record) =>
      record.suite === 'ECDH-P-256' &&
      publicRecords.some((publicRecord) => publicRecord.keyId === record.keyId),
  );
  if (!privateRecord)
    throw new Error('This vault does not contain the legacy P-256 key for this payload.');
  const publicRecord = publicRecords.find((record) => record.keyId === privateRecord.keyId);
  if (!publicRecord) throw new Error('The legacy P-256 public key is unavailable.');
  const privateJwk = JSON.parse(privateRecord.privateKey) as JsonWebKey;
  const publicJwk = JSON.parse(publicRecord.publicKey) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey'],
  );
  const peerKey = await crypto.subtle.importKey(
    'jwk',
    publicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function decryptEncryptedPayload(
  identity: IdentityPrivateKey,
  uid: string,
  peerPublicKeyJson: string,
  ciphertext: string,
  iv: string,
): Promise<{ plaintext: string; key: CryptoKey }> {
  const envelope = parsePayloadEnvelope(iv);
  if (envelope) {
    const key = await unwrapHybridContentKey(identity, uid, envelope);
    return { plaintext: await decryptText(key, ciphertext, envelope.iv), key };
  }
  const key = await deriveLegacyPersonalKey(identity, peerPublicKeyJson);
  return { plaintext: await decryptText(key, ciphertext, iv), key };
}

export async function restoreEncryptedPayloadKey(
  identity: IdentityPrivateKey,
  uid: string,
  peerPublicKeyJson: string,
  iv: string,
): Promise<{ key: CryptoKey; iv: string }> {
  const envelope = parsePayloadEnvelope(iv);
  if (envelope)
    return { key: await unwrapHybridContentKey(identity, uid, envelope), iv: envelope.iv };
  return { key: await deriveLegacyPersonalKey(identity, peerPublicKeyJson), iv };
}
