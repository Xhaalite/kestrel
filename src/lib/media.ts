import { decryptBinary, encryptBinary } from './crypto';
import { MEDIA_LIMITS, type MediaType } from '../types';

export function detectMediaType(mimeType: string): MediaType {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  return 'none';
}

export function validateMediaFile(
  file: File,
): { ok: true; mediaType: Exclude<MediaType, 'none'> } | { ok: false; error: string } {
  const mediaType = detectMediaType(file.type);
  if (mediaType === 'none') {
    return {
      ok: false,
      error: 'Unsupported file format. Please choose an image, audio, or video file.',
    };
  }
  const maxBytes = MEDIA_LIMITS[mediaType];
  if (file.size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      error: `${mediaType.toUpperCase()} exceeds the ${maxMb} MB file size limit.`,
    };
  }
  return { ok: true, mediaType };
}

export async function uploadMediaFile(
  file: File,
  encryptWithKey?: CryptoKey | null,
): Promise<{
  url: string;
  mediaType: Exclude<MediaType, 'none'>;
  mediaName: string;
  mediaIv: string;
}> {
  const check = validateMediaFile(file);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const rawBuffer = await file.arrayBuffer();

  let bodyBuffer: ArrayBuffer = rawBuffer;
  let mimeToSend = file.type;
  let mediaIv = '';

  if (encryptWithKey) {
    const encrypted = await encryptBinary(encryptWithKey, rawBuffer);
    bodyBuffer = encrypted.encryptedBuffer;
    mediaIv = encrypted.iv;
    mimeToSend = 'application/octet-stream';
  }

  const res = await fetch('/api/media', {
    method: 'POST',
    headers: {
      'Content-Type': mimeToSend,
      'X-Mime-Type': mimeToSend,
      'X-File-Name': encodeURIComponent(file.name.slice(0, 120)),
    },
    body: bodyBuffer,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Media upload failed');
  }

  const data = (await res.json()) as { url: string };
  return {
    url: data.url,
    mediaType: check.mediaType,
    mediaName: file.name.slice(0, 120),
    mediaIv,
  };
}

export async function fetchAndDecryptMediaUrl(
  url: string,
  aesKey: CryptoKey,
  iv: string,
  mediaType: MediaType,
): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to fetch encrypted media');
  const encryptedBuf = await res.arrayBuffer();
  const decryptedBuf = await decryptBinary(aesKey, encryptedBuf, iv);
  const fallbackMime =
    mediaType === 'image' ? 'image/png' : mediaType === 'audio' ? 'audio/mpeg' : 'video/mp4';
  const blob = new Blob([decryptedBuf], { type: fallbackMime });
  return URL.createObjectURL(blob);
}

export async function deleteRemoteMedia(mediaUrl: string): Promise<void> {
  if (!mediaUrl.startsWith('/api/media/')) return;
  const response = await fetch(mediaUrl, { method: 'DELETE', credentials: 'same-origin' });
  if (!response.ok) throw new Error('Failed to delete media.');
}

export async function purgeAllRemoteMedia(): Promise<void> {
  const response = await fetch('/api/account-media', {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('Failed to delete account media.');
}
