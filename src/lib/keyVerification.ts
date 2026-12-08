import { computeKeyFingerprint } from './crypto.ts';

const VERIFIED_KEY_PREFIX = 'kestrel:verified-recipient-key:';

type VerificationStorage = Pick<Storage, 'getItem' | 'setItem'>;

function getStorage(storage?: VerificationStorage): VerificationStorage {
  const target = storage ?? globalThis.localStorage;
  if (!target) throw new Error('Browser storage is required to verify recipient keys.');
  return target;
}

function getStorageKey(uid: string): string {
  if (!uid) throw new Error('A recipient account is required to verify its key.');
  return `${VERIFIED_KEY_PREFIX}${encodeURIComponent(uid)}`;
}

export async function getRecipientKeyVerification(
  uid: string,
  publicKeyJwk: string,
  storage?: VerificationStorage,
): Promise<{ fingerprint: string; verified: boolean }> {
  const fingerprint = await computeKeyFingerprint(publicKeyJwk);
  const pinnedFingerprint = getStorage(storage).getItem(getStorageKey(uid));
  return { fingerprint, verified: pinnedFingerprint === fingerprint };
}

export async function verifyAndPinRecipientKey(
  uid: string,
  publicKeyJwk: string,
  suppliedFingerprint: string,
  storage?: VerificationStorage,
): Promise<string> {
  const target = getStorage(storage);
  const key = getStorageKey(uid);
  const fingerprint = await computeKeyFingerprint(publicKeyJwk);
  const normalizedSupplied = suppliedFingerprint.replace(/\s+/g, '').toUpperCase();
  const normalizedExpected = fingerprint.replace(/\s+/g, '');
  if (!/^[0-9A-F]{32}$/.test(normalizedSupplied) || normalizedSupplied !== normalizedExpected) {
    throw new Error(
      'The fingerprint does not match. Compare it with the recipient through a separate trusted channel.',
    );
  }
  target.setItem(key, fingerprint);
  return fingerprint;
}

export async function assertRecipientKeyVerified(
  uid: string,
  publicKeyJwk: string,
  storage?: VerificationStorage,
): Promise<void> {
  const { verified } = await getRecipientKeyVerification(uid, publicKeyJwk, storage);
  if (!verified) {
    throw new Error(
      'Recipient key is not verified on this device. Compare the full fingerprint through a separate trusted channel before sending.',
    );
  }
}
