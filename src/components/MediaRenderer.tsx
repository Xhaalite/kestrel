import React, { useEffect, useState } from 'react';
import { FileAudio, ImageOff, Lock } from 'lucide-react';
import { fetchAndDecryptMediaUrl } from '../lib/media';
import type { MediaType } from '../types';

interface MediaRendererProps {
  mediaUrl: string;
  mediaType: MediaType;
  mediaName: string;
  mediaIv: string;
  decryptionKey: CryptoKey | null;
}

export const MediaRenderer: React.FC<MediaRendererProps> = ({
  mediaUrl,
  mediaType,
  mediaName,
  mediaIv,
  decryptionKey,
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string>(mediaIv ? '' : mediaUrl);
  const [error, setError] = useState(false);
  const [decrypting, setDecrypting] = useState(Boolean(mediaIv));

  useEffect(() => {
    if (!mediaUrl || mediaType === 'none') return;
    if (!mediaIv) {
      setResolvedUrl(mediaUrl);
      setDecrypting(false);
      return;
    }
    if (!decryptionKey) {
      setDecrypting(false);
      return;
    }

    let objectUrl = '';
    let cancelled = false;
    setDecrypting(true);
    setError(false);

    fetchAndDecryptMediaUrl(mediaUrl, decryptionKey, mediaIv, mediaType)
      .then((blobUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        objectUrl = blobUrl;
        setResolvedUrl(blobUrl);
        setDecrypting(false);
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setDecrypting(false);
        }
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [mediaUrl, mediaType, mediaIv, decryptionKey]);

  if (!mediaUrl || mediaType === 'none') return null;

  if (mediaIv && !decryptionKey) {
    return (
      <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
        <Lock className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
        <span>Unlock your E2EE Vault to decrypt {mediaType} attachment ({mediaName || 'encrypted file'}).</span>
      </div>
    );
  }

  if (decrypting) {
    return (
      <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 text-xs text-slate-500 dark:text-slate-400">
        Decrypting media attachment...
      </div>
    );
  }

  if (error || !resolvedUrl) {
    return (
      <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <ImageOff className="w-4 h-4 shrink-0" />
        <span>Media unavailable ({mediaName || mediaType})</span>
      </div>
    );
  }

  if (mediaType === 'image') {
    return (
      <div className="mt-3 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900">
        <img
          src={resolvedUrl}
          alt={mediaName || 'Attached image'}
          referrerPolicy="no-referrer"
          onError={() => setError(true)}
          className="w-full max-h-[420px] object-cover"
        />
      </div>
    );
  }

  if (mediaType === 'audio') {
    return (
      <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 mb-2">
          <FileAudio className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span className="truncate">{mediaName || 'Audio clip'}</span>
        </div>
        <audio controls src={resolvedUrl} className="w-full h-9" />
      </div>
    );
  }

  if (mediaType === 'video') {
    return (
      <div className="mt-3 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-black">
        <video
          controls
          playsInline
          preload="metadata"
          src={resolvedUrl}
          className="w-full max-h-[420px]"
        />
      </div>
    );
  }

  return null;
};
