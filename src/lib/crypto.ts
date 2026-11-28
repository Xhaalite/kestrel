// End-to-End Encryption engine using Web Crypto API (ECDH P-256 + AES-GCM-256 + PBKDF2)

const IDB_NAME = 'kestrel_e2ee_keystore';
const IDB_STORE = 'keys';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function computeKeyFingerprint(publicKeyJwkStr: string): Promise<string> {
  const encoded = new TextEncoder().encode(publicKeyJwkStr);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .match(/.{1,4}/g)!
    .slice(0, 8)
    .join(' ');
}

export async function generateIdentityKeyPair(): Promise<{
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeyJwk: string;
  keyFingerprint: string;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits'],
  );
  const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicKeyJwk = JSON.stringify(pubJwk);
  const keyFingerprint = await computeKeyFingerprint(publicKeyJwk);
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    publicKeyJwk,
    keyFingerprint,
  };
}

async function deriveVaultWrappingKey(passphrase: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: 120000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function wrapPrivateKeyWithPassphrase(
  privateKey: CryptoKey,
  passphrase: string,
): Promise<{ encryptedPrivateKey: string; keySalt: string; keyIv: string }> {
  const privJwk = await crypto.subtle.exportKey('jwk', privateKey);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveVaultWrappingKey(passphrase, salt);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    new TextEncoder().encode(JSON.stringify(privJwk)),
  );
  return {
    encryptedPrivateKey: bytesToBase64(new Uint8Array(ciphertext)),
    keySalt: bytesToBase64(salt),
    keyIv: bytesToBase64(iv),
  };
}

export async function unwrapPrivateKeyWithPassphrase(
  encryptedPrivateKey: string,
  keySalt: string,
  keyIv: string,
  passphrase: string,
): Promise<CryptoKey> {
  const salt = base64ToBytes(keySalt);
  const iv = base64ToBytes(keyIv);
  const cipherBytes = base64ToBytes(encryptedPrivateKey);
  const wrappingKey = await deriveVaultWrappingKey(passphrase, salt);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(cipherBytes),
  );
  const jwk = JSON.parse(new TextDecoder().decode(plainBuffer)) as JsonWebKey;
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits'],
  );
}

export async function deriveSharedAesKey(
  myPrivateKey: CryptoKey,
  peerPublicKeyJwkStr: string,
): Promise<CryptoKey> {
  const peerJwk = JSON.parse(peerPublicKeyJwkStr) as JsonWebKey;
  const peerPub = await crypto.subtle.importKey(
    'jwk',
    peerJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerPub },
    myPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function derivePersonalAesKey(
  myPrivateKey: CryptoKey,
  myPublicKeyJwkStr: string,
): Promise<CryptoKey> {
  return deriveSharedAesKey(myPrivateKey, myPublicKeyJwkStr);
}

export async function encryptText(
  aesKey: CryptoKey,
  plaintext: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    aesKey,
    new TextEncoder().encode(plaintext),
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptText(
  aesKey: CryptoKey,
  ciphertext: string,
  iv: string,
): Promise<string> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(iv)) },
    aesKey,
    toArrayBuffer(base64ToBytes(ciphertext)),
  );
  return new TextDecoder().decode(plain);
}

export async function encryptBinary(
  aesKey: CryptoKey,
  buffer: ArrayBuffer,
): Promise<{ encryptedBuffer: ArrayBuffer; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    aesKey,
    buffer,
  );
  return {
    encryptedBuffer,
    iv: bytesToBase64(iv),
  };
}

export async function decryptBinary(
  aesKey: CryptoKey,
  encryptedBuffer: ArrayBuffer,
  iv: string,
): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(iv)) },
    aesKey,
    encryptedBuffer,
  );
}

// IndexedDB cache for unlocked CryptoKey handle (keeps private key out of localStorage)
function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalPrivateKey(uid: string, privateKey: CryptoKey): Promise<void> {
  try {
    const db = await openKeyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(privateKey, uid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // IndexedDB unavailable in private browsing; memory key remains active
  }
}

export async function loadLocalPrivateKey(uid: string): Promise<CryptoKey | null> {
  try {
    const db = await openKeyDb();
    return await new Promise<CryptoKey | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(uid);
      req.onsuccess = () => resolve((req.result as CryptoKey | undefined) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearLocalPrivateKey(uid: string): Promise<void> {
  try {
    const db = await openKeyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(uid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}
