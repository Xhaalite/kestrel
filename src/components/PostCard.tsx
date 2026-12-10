import React, { useEffect, useState } from 'react';
import { Bookmark, Heart, Lock, MessageCircle, Pencil, Repeat2, Trash2 } from 'lucide-react';
import { decryptEncryptedPayload, type IdentityPrivateKey } from '../lib/hybridCrypto';
import { MAX_POST_LENGTH, type PostItem, type Timestamp, type UserProfile } from '../types';
import { MediaRenderer } from './MediaRenderer';
import { LinkPreview } from './LinkPreview';

export interface PostCardProps {
  post: PostItem;
  currentUser: UserProfile;
  authorProfile?: UserProfile;
  privateKey: IdentityPrivateKey | null;
  liked: boolean;
  bookmarked: boolean;
  repostedPost?: PostItem | null;
  onSelectHashtag: (tag: string) => void;
  onSelectUser: (uidOrHandle: string) => void;
  onToggleLike: (post: PostItem) => Promise<void>;
  onToggleBookmark: (post: PostItem) => Promise<void>;
  onReply: (post: PostItem) => void;
  onRepost: (post: PostItem) => void;
  onUpdatePost: (post: PostItem, newContent: string) => Promise<void>;
  onDeletePost: (post: PostItem) => Promise<void>;
  onOpenThread?: (post: PostItem) => void;
  onOpenQuotedPost?: (quotedPost: PostItem) => void;
}

export function formatRelativeTime(ts?: Timestamp | null): string {
  if (!ts) return 'now';
  const date =
    ts instanceof Date
      ? ts
      : typeof ts === 'number' || typeof ts === 'string'
        ? new Date(ts)
        : ts.toDate();
  if (Number.isNaN(date.getTime())) return 'now';
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const PostCard: React.FC<PostCardProps> = ({
  post,
  currentUser,
  authorProfile,
  privateKey,
  liked,
  bookmarked,
  repostedPost,
  onSelectHashtag,
  onSelectUser,
  onToggleLike,
  onToggleBookmark,
  onReply,
  onRepost,
  onUpdatePost,
  onDeletePost,
  onOpenThread,
  onOpenQuotedPost,
}) => {
  const isOwner = post.authorUid === currentUser.uid;
  const displayAuthorName = authorProfile?.displayName || post.authorName;
  const displayAuthorHandle = authorProfile?.handle || post.authorHandle;
  const displayAuthorAvatar = authorProfile?.avatarUrl ?? post.authorAvatar;

  const [displayText, setDisplayText] = useState(post.isEncrypted ? '' : post.content);
  const [personalKey, setPersonalKey] = useState<CryptoKey | null>(null);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    if (!post.isEncrypted) {
      setDisplayText(post.content);
      setPersonalKey(null);
      return;
    }
    if (!privateKey || !isOwner || !post.encryptionIv) {
      setDisplayText('');
      setPersonalKey(null);
      return;
    }

    let cancelled = false;
    decryptEncryptedPayload(
      privateKey,
      currentUser.uid,
      currentUser.publicKeyJwk,
      post.content,
      post.encryptionIv,
    )
      .then(({ key, plaintext }) => {
        if (cancelled) return;
        setPersonalKey(key);
        setDisplayText(plaintext);
      })
      .catch(() => {
        if (!cancelled) setDisplayText('[Unable to decrypt private post]');
      });

    return () => {
      cancelled = true;
    };
  }, [
    post.content,
    post.encryptionIv,
    post.isEncrypted,
    privateKey,
    isOwner,
    currentUser.publicKeyJwk,
  ]);

  const startEdit = () => {
    setEditValue(displayText);
    setEditError(null);
    setEditing(true);
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editValue.length > MAX_POST_LENGTH) {
      setEditError(`Cannot exceed ${MAX_POST_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setEditError(null);
    try {
      await onUpdatePost(post, editValue);
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update post.');
    } finally {
      setBusy(false);
    }
  };

  const renderRichText = (text: string) => {
    const tokens = text.split(/(\s+)/);
    return tokens.map((tok, idx) => {
      if (/^#[a-zA-Z0-9_]{1,39}$/.test(tok)) {
        const tag = tok.slice(1).toLowerCase();
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectHashtag(tag);
            }}
            className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
          >
            {tok}
          </button>
        );
      }
      if (/^@[a-zA-Z0-9_]{3,30}$/.test(tok)) {
        const handle = tok.slice(1).toLowerCase();
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectUser(handle);
            }}
            className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
          >
            {tok}
          </button>
        );
      }
      return <React.Fragment key={idx}>{tok}</React.Fragment>;
    });
  };

  return (
    <article className="px-4 py-4 border-b border-slate-200 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors">
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => onSelectUser(post.authorUid)}
          className="w-10 h-10 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-sm font-semibold text-slate-700 dark:text-slate-200"
        >
          {displayAuthorAvatar ? (
            <img
              src={displayAuthorAvatar}
              alt={displayAuthorName}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : (
            displayAuthorName.slice(0, 1).toUpperCase()
          )}
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm min-w-0 flex-wrap">
              <button
                type="button"
                onClick={() => onSelectUser(post.authorUid)}
                className="font-semibold text-slate-900 dark:text-slate-100 hover:underline truncate"
              >
                {displayAuthorName}
              </button>
              <button
                type="button"
                onClick={() => onSelectUser(post.authorUid)}
                className="text-slate-500 dark:text-slate-400 truncate"
              >
                @{displayAuthorHandle}
              </button>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {formatRelativeTime(post.createdAt)}
              </span>
              {post.edited && (
                <>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">Edited</span>
                </>
              )}
              {post.isEncrypted && (
                <>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 font-medium">
                    <Lock className="w-3 h-3" />
                    Private E2EE
                  </span>
                </>
              )}
            </div>

            {isOwner && !editing && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={startEdit}
                  title="Edit post"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    title="Delete post"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await onDeletePost(post);
                      }}
                      className="px-2 py-1 rounded-md bg-red-600 text-white font-medium hover:bg-red-700"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {editing ? (
            <form onSubmit={saveEdit} className="mt-2">
              <textarea
                rows={3}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                className="w-full p-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span
                  className={`font-mono text-xs tabular-nums ${
                    editValue.length > MAX_POST_LENGTH ? 'text-red-600' : 'text-slate-500'
                  }`}
                >
                  {MAX_POST_LENGTH - editValue.length} remaining
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy || editValue.length > MAX_POST_LENGTH}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {busy ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </div>
              {editError && <p className="mt-1 text-xs text-red-600">{editError}</p>}
            </form>
          ) : (
            <>
              {post.isEncrypted && !displayText ? (
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 italic">
                  Encrypted private post — unlock your Vault to read.
                </p>
              ) : (
                displayText && (
                  <div
                    onClick={() => onOpenThread?.(post)}
                    className={`mt-1.5 text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words ${
                      onOpenThread ? 'cursor-pointer' : ''
                    }`}
                  >
                    {renderRichText(displayText)}
                  </div>
                )
              )}

              <MediaRenderer
                mediaUrl={post.mediaUrl}
                mediaType={post.mediaType}
                mediaName={post.mediaName}
                mediaIv={post.mediaIv}
                decryptionKey={personalKey}
              />

              {post.linkMetadata && (
                <div className="mt-3">
                  <LinkPreview metadata={post.linkMetadata} />
                </div>
              )}

              {repostedPost && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    (onOpenQuotedPost ?? onOpenThread)?.(repostedPost);
                  }}
                  className="mt-3 w-full text-left p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 hover:border-blue-400 dark:hover:border-blue-600 transition-colors"
                >
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {repostedPost.authorName}
                    </span>
                    <span>@{repostedPost.authorHandle}</span>
                    <span>·</span>
                    <span className="font-mono tabular-nums">
                      {formatRelativeTime(repostedPost.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-700 dark:text-slate-300 line-clamp-3">
                    {repostedPost.isEncrypted ? '[Encrypted private post]' : repostedPost.content}
                  </p>
                </button>
              )}
            </>
          )}

          <div className="mt-3 flex items-center justify-between max-w-md text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => onReply(post)}
              className="min-h-[36px] px-2 -ml-2 rounded-lg flex items-center gap-1.5 text-xs hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span className="font-mono tabular-nums">{post.repliesCount}</span>
            </button>

            <button
              type="button"
              onClick={() => onRepost(post)}
              className="min-h-[36px] px-2 rounded-lg flex items-center gap-1.5 text-xs hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors"
            >
              <Repeat2 className="w-4 h-4" />
              <span className="font-mono tabular-nums">{post.repostsCount}</span>
            </button>

            <button
              type="button"
              onClick={() => void onToggleLike(post)}
              className={`min-h-[36px] px-2 rounded-lg flex items-center gap-1.5 text-xs transition-colors ${
                liked
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30'
              }`}
            >
              <Heart className={`w-4 h-4 ${liked ? 'fill-current' : ''}`} />
              <span className="font-mono tabular-nums">{post.likesCount}</span>
            </button>

            <button
              type="button"
              onClick={() => void onToggleBookmark(post)}
              aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark post'}
              className={`min-h-[36px] px-2 rounded-lg flex items-center gap-1.5 text-xs transition-colors ${
                bookmarked
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30'
              }`}
            >
              <Bookmark className={`w-4 h-4 ${bookmarked ? 'fill-current' : ''}`} />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};

export default PostCard;
