import React, { useRef, useState } from 'react';
import { Film, Globe, Image as ImageIcon, Lock, Music, X, Smile } from 'lucide-react';
import { validateMediaFile } from '../lib/media';
import { MAX_POST_LENGTH, type PostItem, type UserProfile, type LinkMetadata } from '../types';
import { EmojiBoard } from './EmojiBoard';
import { LinkPreview } from './LinkPreview';
import { extractUrls, fetchLinkMetadata } from '../lib/linkMetadata';

interface PostComposerProps {
  currentUser: UserProfile;
  vaultUnlocked: boolean;
  replyTo?: PostItem | null;
  repostOf?: PostItem | null;
  placeholder?: string;
  onCancelContext?: () => void;
  onSubmit: (params: {
    content: string;
    mediaFile: File | null;
    encryptPost: boolean;
    linkMetadata: LinkMetadata | null;
  }) => Promise<void>;
}

export const PostComposer: React.FC<PostComposerProps> = ({
  currentUser,
  vaultUnlocked,
  replyTo,
  repostOf,
  placeholder,
  onCancelContext,
  onSubmit,
}) => {
  const [content, setContent] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaPreview, setMediaPreview] = useState<string>('');
  const [encryptPost, setEncryptPost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showEmojiBoard, setShowEmojiBoard] = useState(false);
  const [linkMetadata, setLinkMetadata] = useState<LinkMetadata | null>(null);
  const [fetchingLink, setFetchingLink] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const remaining = MAX_POST_LENGTH - content.length;
  const overLimit = remaining < 0;
  const progress = Math.min(100, Math.round((content.length / MAX_POST_LENGTH) * 100));
  const ringColor = overLimit
    ? 'stroke-red-600'
    : remaining <= 20
      ? 'stroke-amber-500'
      : 'stroke-blue-600 dark:stroke-blue-400';

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = validateMediaFile(file);
    if (!validation.ok) {
      setError(validation.error);
      e.target.value = '';
      return;
    }
    if (mediaPreview) URL.revokeObjectURL(mediaPreview);
    setMediaFile(file);
    setMediaPreview(URL.createObjectURL(file));
  };

  const handleEmojiSelect = (emoji: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const newContent = content.slice(0, start) + emoji + content.slice(end);
    setContent(newContent);
    setShowEmojiBoard(false);

    setTimeout(() => {
      textarea.selectionStart = textarea.selectionEnd = start + emoji.length;
      textarea.focus();
    }, 0);
  };

  const previewUrl = encryptPost ? undefined : extractUrls(content)[0];
  const activePreview = linkMetadata?.url === previewUrl ? linkMetadata : null;

  const loadPreview = async () => {
    if (!previewUrl || fetchingLink) return;
    setFetchingLink(true);
    try {
      setLinkMetadata(await fetchLinkMetadata(previewUrl));
    } finally {
      setFetchingLink(false);
    }
  };

  const clearMedia = () => {
    if (mediaPreview) URL.revokeObjectURL(mediaPreview);
    setMediaFile(null);
    setMediaPreview('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (overLimit) {
      setError(`Exceeds ${MAX_POST_LENGTH}-character limit.`);
      return;
    }
    if (!content.trim() && !mediaFile && !repostOf) {
      setError('Write something or attach media before posting.');
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({ content, mediaFile, encryptPost, linkMetadata: activePreview });
      setContent('');
      clearMedia();
      setEncryptPost(false);
      setLinkMetadata(null);
      onCancelContext?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish post.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="p-4 border-b border-slate-200 dark:border-slate-800">
      {(replyTo || repostOf) && (
        <div className="mb-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>
            {replyTo
              ? `Replying to @${replyTo.authorHandle}`
              : `Quoting @${repostOf?.authorHandle}`}
          </span>
          {onCancelContext && (
            <button
              type="button"
              onClick={onCancelContext}
              className="hover:text-slate-900 dark:hover:text-slate-200"
            >
              Cancel
            </button>
          )}
        </div>
      )}

      <div className="flex gap-3">
        <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-sm font-semibold text-slate-700 dark:text-slate-200">
          {currentUser.avatarUrl ? (
            <img
              src={currentUser.avatarUrl}
              alt={currentUser.displayName}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : (
            currentUser.displayName.slice(0, 1).toUpperCase()
          )}
        </div>

        <div className="flex-1 min-w-0">
          <textarea
            ref={textareaRef}
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={
              placeholder ||
              (encryptPost
                ? 'Write an end-to-end encrypted private note...'
                : 'Share a thought, #hashtag, or @mention...')
            }
            className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
          />

          {mediaFile && mediaPreview && (
            <div className="relative mt-2 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={clearMedia}
                aria-label="Remove attachment"
                className="absolute top-2 right-2 z-10 w-8 h-8 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-black"
              >
                <X className="w-4 h-4" />
              </button>
              {mediaFile.type.startsWith('image/') && (
                <img
                  src={mediaPreview}
                  alt="Upload preview"
                  className="w-full max-h-64 object-cover"
                />
              )}
              {mediaFile.type.startsWith('audio/') && (
                <div className="p-3">
                  <p className="text-xs text-slate-600 dark:text-slate-300 mb-2 truncate">
                    {mediaFile.name}
                  </p>
                  <audio controls src={mediaPreview} className="w-full h-9" />
                </div>
              )}
              {mediaFile.type.startsWith('video/') && (
                <video controls src={mediaPreview} className="w-full max-h-64 bg-black" />
              )}
            </div>
          )}

          {activePreview && (
            <div className="mt-2">
              <LinkPreview metadata={activePreview} onRemove={() => setLinkMetadata(null)} />
            </div>
          )}

          {previewUrl && !activePreview && !fetchingLink && (
            <button
              type="button"
              onClick={loadPreview}
              className="mt-2 text-xs text-blue-700 dark:text-blue-300"
            >
              Fetch link preview
            </button>
          )}

          {fetchingLink && (
            <div className="mt-2 p-3 bg-slate-50 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500 dark:text-slate-400">Loading preview...</p>
            </div>
          )}

          {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,audio/*,video/*"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach image (max 5 MB)"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 transition-colors"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach audio (max 10 MB)"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 transition-colors"
              >
                <Music className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach video (max 25 MB)"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 transition-colors"
              >
                <Film className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowEmojiBoard(!showEmojiBoard)}
                title="Add emoji"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-slate-800 transition-colors"
              >
                <Smile className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setEncryptPost((v) => !v)}
                disabled={!vaultUnlocked}
                title={
                  vaultUnlocked
                    ? 'Toggle private E2EE encryption'
                    : 'Unlock Vault to encrypt private posts'
                }
                className={`ml-1 px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  encryptPost
                    ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                } disabled:opacity-40`}
              >
                {encryptPost ? <Lock className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
                <span>{encryptPost ? 'Private E2EE' : 'Public'}</span>
              </button>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="flex items-center gap-1.5">
                <svg className="w-5 h-5 -rotate-90" viewBox="0 0 24 24">
                  <circle
                    cx="12"
                    cy="12"
                    r="9"
                    fill="none"
                    strokeWidth="2.5"
                    className="stroke-slate-200 dark:stroke-slate-700"
                  />
                  <circle
                    cx="12"
                    cy="12"
                    r="9"
                    fill="none"
                    strokeWidth="2.5"
                    strokeDasharray={56.5}
                    strokeDashoffset={56.5 - (56.5 * progress) / 100}
                    strokeLinecap="round"
                    className={ringColor}
                  />
                </svg>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    overLimit
                      ? 'text-red-600 dark:text-red-400 font-semibold'
                      : remaining <= 20
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {remaining}
                </span>
              </div>

              <button
                type="submit"
                disabled={submitting || overLimit}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {submitting ? 'Publishing...' : replyTo ? 'Reply' : 'Post'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {showEmojiBoard && (
        <EmojiBoard onEmojiSelect={handleEmojiSelect} onClose={() => setShowEmojiBoard(false)} />
      )}
    </form>
  );
};
