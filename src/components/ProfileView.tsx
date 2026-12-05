import React, { useRef, useState } from 'react';
import { Camera, Lock, MessageSquare, Pencil } from 'lucide-react';
import {
  deleteRemoteMedia,
  uploadMediaFile,
  validateMediaFile,
} from '../lib/media';
import { updateUserProfile } from '../lib/socialApi';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  type PostItem,
  type UserProfile,
} from '../types';
import { PostCard } from './PostCard';

interface ProfileViewProps {
  viewedUser: UserProfile;
  currentUser: UserProfile;
  posts: PostItem[];
  allUsersByUid: Map<string, UserProfile>;
  privateKey: IdentityPrivateKey | null;
  isFollowing: boolean;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
  onToggleFollow: (target: UserProfile) => Promise<void>;
  onStartDm: (targetUid: string) => void;
  onSelectHashtag: (tag: string) => void;
  onSelectUser: (uidOrHandle: string) => void;
  onToggleLike: (post: PostItem) => Promise<void>;
  onToggleBookmark: (post: PostItem) => Promise<void>;
  onReply: (post: PostItem) => void;
  onRepost: (post: PostItem) => void;
  onUpdatePost: (post: PostItem, newContent: string) => Promise<void>;
  onDeletePost: (post: PostItem) => Promise<void>;
  onProfileUpdated: (profile: UserProfile) => void;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  viewedUser,
  currentUser,
  posts,
  allUsersByUid,
  privateKey,
  isFollowing,
  likedPostIds,
  bookmarkedPostIds,
  onToggleFollow,
  onStartDm,
  onSelectHashtag,
  onSelectUser,
  onToggleLike,
  onToggleBookmark,
  onReply,
  onRepost,
  onUpdatePost,
  onDeletePost,
  onProfileUpdated,
}) => {
  const isOwner = viewedUser.uid === currentUser.uid;
  const [subTab, setSubTab] = useState<'posts' | 'media' | 'encrypted'>(
    'posts',
  );
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(viewedUser.displayName);
  const [handle, setHandle] = useState(viewedUser.handle);
  const [bio, setBio] = useState(viewedUser.bio);
  const [avatarUrl, setAvatarUrl] = useState(viewedUser.avatarUrl);
  const [bannerUrl, setBannerUrl] = useState(viewedUser.bannerUrl);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  // Uploads stay temporary until profile metadata is saved; cancel/replacement removes them.
  const pendingUploadsRef = useRef<Set<string>>(new Set());

  const userPosts = posts.filter((p) => {
    if (p.authorUid !== viewedUser.uid) return false;
    if (subTab === 'media') return p.mediaType !== 'none' && !p.isEncrypted;
    if (subTab === 'encrypted') return p.isEncrypted && isOwner;
    return !p.isEncrypted;
  });

  const handleImageUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'avatar' | 'banner',
  ) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    const validation = validateMediaFile(file);
    if (!validation.ok || validation.mediaType !== 'image') {
      setError(
        validation.ok ? 'Please select an image file.' : validation.error,
      );
      input.value = '';
      return;
    }
    if (
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(
        file.type,
      )
    ) {
      setError('Choose a JPEG, PNG, WebP, or GIF image.');
      input.value = '';
      return;
    }
    setUploading(true);
    try {
      const uploaded = await uploadMediaFile(file, null);
      pendingUploadsRef.current.add(uploaded.url);
      const previousUrl = target === 'avatar' ? avatarUrl : bannerUrl;
      if (
        previousUrl &&
        pendingUploadsRef.current.has(previousUrl) &&
        previousUrl !== uploaded.url
      ) {
        await deleteRemoteMedia(previousUrl);
        pendingUploadsRef.current.delete(previousUrl);
      }
      if (target === 'avatar') setAvatarUrl(uploaded.url);
      else setBannerUrl(uploaded.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      input.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const savedProfile = await updateUserProfile(currentUser.uid, {
        displayName,
        handle,
        bio,
        avatarUrl,
        bannerUrl,
        isDiscoverable: currentUser.isDiscoverable,
      });
      onProfileUpdated(savedProfile);
      setEditing(false);
      // Remove replaced or abandoned files only after the new profile URLs are committed.
      const keptUrls = new Set([avatarUrl, bannerUrl].filter(Boolean));
      const cleanupUrls = new Set([viewedUser.avatarUrl, viewedUser.bannerUrl].filter(Boolean));
      for (const keptUrl of keptUrls) cleanupUrls.delete(keptUrl);
      for (const pendingUrl of pendingUploadsRef.current) {
        if (!keptUrls.has(pendingUrl)) cleanupUrls.add(pendingUrl);
      }
      const cleanupList = Array.from(cleanupUrls);
      if (cleanupList.length > 0) {
        const cleanupResults = await Promise.allSettled(
          cleanupList.map(deleteRemoteMedia),
        );
        cleanupResults.forEach((result, index) => {
          if (result.status === 'fulfilled') pendingUploadsRef.current.delete(cleanupList[index]);
        });
        if (cleanupResults.some((result) => result.status === 'rejected')) {
          setError(
            'Profile saved, but an unused image could not be removed from storage.',
          );
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update profile.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEdit = async () => {
    setError(null);
    const pending = Array.from(pendingUploadsRef.current);
    const results = await Promise.allSettled(pending.map(deleteRemoteMedia));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled')
        pendingUploadsRef.current.delete(pending[index]);
    });
    if (results.some((result) => result.status === 'rejected')) {
      setError(
        'Could not remove a temporary image upload. Try cancelling again.',
      );
      return;
    }
    setDisplayName(viewedUser.displayName);
    setHandle(viewedUser.handle);
    setBio(viewedUser.bio);
    setAvatarUrl(viewedUser.avatarUrl);
    setBannerUrl(viewedUser.bannerUrl);
    setEditing(false);
  };

  return (
    <div>
      {/* Banner */}
      <div className='h-36 sm:h-44 bg-gradient-to-r from-slate-200 via-slate-100 to-blue-100 dark:from-slate-900 dark:via-slate-800 dark:to-blue-950 relative overflow-hidden'>
        {(editing && isOwner ? bannerUrl : viewedUser.bannerUrl) && (
          <img
            src={editing && isOwner ? bannerUrl : viewedUser.bannerUrl}
            alt='Profile banner'
            referrerPolicy='no-referrer'
            className='w-full h-full object-cover'
          />
        )}
      </div>

      {/* Header & Stats */}
      <div className='px-4 pb-4 border-b border-slate-200 dark:border-slate-800'>
        <div className='flex items-end justify-between -mt-10 sm:-mt-12'>
          <div className='-mt-12 sm:-mt-16 w-20 h-20 sm:w-24 sm:h-24 relative z-10 shrink-0 rounded-full border-4 border-white dark:border-[#090D16] overflow-hidden bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-2xl font-bold text-slate-700 dark:text-slate-200'>
            {(editing && isOwner ? avatarUrl : viewedUser.avatarUrl) ? (
              <img
                src={editing && isOwner ? avatarUrl : viewedUser.avatarUrl}
                alt={viewedUser.displayName}
                referrerPolicy='no-referrer'
                className='w-full h-full object-cover'
              />
            ) : (
              viewedUser.displayName.slice(0, 1).toUpperCase()
            )}
          </div>

          <div className='flex items-center gap-2 pt-12'>
            {isOwner ? (
              <div className='flex flex-wrap items-center gap-3'>
                <button
                  type='button'
                  onClick={() => {
                    if (editing) {
                      void handleCancelEdit();
                      return;
                    }
                    setDisplayName(viewedUser.displayName);
                    setHandle(viewedUser.handle);
                    setBio(viewedUser.bio);
                    setAvatarUrl(viewedUser.avatarUrl);
                    setBannerUrl(viewedUser.bannerUrl);
                    setError(null);
                    setEditing(true);
                  }}
                  className='px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5'
                >
                  <Pencil className='w-3.5 h-3.5' />
                  <span>{editing ? 'Close Editor' : 'Edit Profile'}</span>
                </button>
              </div>
            ) : (
              <>
                <button
                  type='button'
                  onClick={() => onStartDm(viewedUser.uid)}
                  className='px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5'
                >
                  <MessageSquare className='w-3.5 h-3.5' />
                  <span>Message</span>
                </button>
                <button
                  type='button'
                  onClick={() => void onToggleFollow(viewedUser)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
                    isFollowing
                      ? 'border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                >
                  {isFollowing ? 'Following' : 'Follow'}
                </button>
              </>
            )}
          </div>
        </div>

        <div className='mt-3'>
          <h2 className='font-display text-xl font-bold text-slate-900 dark:text-slate-100'>
            {viewedUser.displayName}
          </h2>
          <p className='text-sm text-slate-500 dark:text-slate-400'>
            @{viewedUser.handle}
          </p>
          {viewedUser.bio && (
            <p className='mt-2.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed'>
              {viewedUser.bio}
            </p>
          )}
          <div className='mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400'>
            <span>
              <strong className='font-mono tabular-nums text-slate-900 dark:text-slate-100'>
                {viewedUser.followingCount}
              </strong>{' '}
              Following
            </span>
            <span>
              <strong className='font-mono tabular-nums text-slate-900 dark:text-slate-100'>
                {viewedUser.followersCount}
              </strong>{' '}
              Followers
            </span>
            <span>
              <strong className='font-mono tabular-nums text-slate-900 dark:text-slate-100'>
                {viewedUser.postsCount}
              </strong>{' '}
              Posts
            </span>
            <span className='font-mono text-[11px] text-slate-400'>
              Key {viewedUser.keyFingerprint.slice(0, 14)}
            </span>
          </div>
        </div>

        {error && (
          <p
            role='alert'
            className='mt-3 text-xs text-red-600 dark:text-red-400'
          >
            {error}
          </p>
        )}

        {editing && isOwner && (
          <form
            onSubmit={handleSaveProfile}
            className='mt-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-3'
          >
            <div className='flex flex-wrap items-center gap-3'>
              <input
                ref={avatarInputRef}
                type='file'
                accept='image/jpeg,image/png,image/webp,image/gif'
                onChange={(e) => void handleImageUpload(e, 'avatar')}
                className='hidden'
              />
              <input
                ref={bannerInputRef}
                type='file'
                accept='image/jpeg,image/png,image/webp,image/gif'
                onChange={(e) => void handleImageUpload(e, 'banner')}
                className='hidden'
              />
              <button
                type='button'
                onClick={() => avatarInputRef.current?.click()}
                disabled={uploading || saving}
                className='px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 flex items-center gap-1.5'
              >
                <Camera className='w-3.5 h-3.5' />
                <span>Upload Avatar</span>
              </button>
              {avatarUrl && (
                <button
                  type='button'
                  onClick={() => setAvatarUrl('')}
                  disabled={uploading || saving}
                  className='text-xs text-red-600 disabled:opacity-50'
                >
                  Remove avatar
                </button>
              )}
              <button
                type='button'
                onClick={() => bannerInputRef.current?.click()}
                disabled={uploading || saving}
                className='px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 flex items-center gap-1.5'
              >
                <Camera className='w-3.5 h-3.5' />
                <span>Upload Banner</span>
              </button>
              {bannerUrl && (
                <button
                  type='button'
                  onClick={() => setBannerUrl('')}
                  disabled={uploading || saving}
                  className='text-xs text-red-600 disabled:opacity-50'
                >
                  Remove banner
                </button>
              )}
            </div>

            <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
              <div>
                <label className='block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'>
                  Display name
                </label>
                <input
                  type='text'
                  required
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className='w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
                />
              </div>
              <div>
                <label className='block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'>
                  Handle
                </label>
                <input
                  type='text'
                  required
                  minLength={3}
                  maxLength={30}
                  value={handle}
                  onChange={(e) =>
                    setHandle(
                      e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
                    )
                  }
                  className='w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
                />
              </div>
            </div>

            <div>
              <label className='block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'>
                Bio ({bio.length}/{MAX_BIO_LENGTH})
              </label>
              <textarea
                rows={2}
                maxLength={MAX_BIO_LENGTH}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className='w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
              />
            </div>

            <div className='flex justify-end gap-2'>
              <button
                type='button'
                onClick={() => void handleCancelEdit()}
                disabled={saving || uploading}
                className='px-3 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300'
              >
                Cancel
              </button>
              <button
                type='submit'
                disabled={saving || uploading}
                className='px-4 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'
              >
                {uploading
                  ? 'Uploading image...'
                  : saving
                    ? 'Saving...'
                    : 'Save Changes'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Sub-Tabs */}
      <div className='flex border-b border-slate-200 dark:border-slate-800 text-xs font-semibold'>
        <button
          type='button'
          onClick={() => setSubTab('posts')}
          className={`flex-1 py-3 text-center transition-colors ${
            subTab === 'posts'
              ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Posts
        </button>
        <button
          type='button'
          onClick={() => setSubTab('media')}
          className={`flex-1 py-3 text-center transition-colors ${
            subTab === 'media'
              ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Media
        </button>
        {isOwner && (
          <button
            type='button'
            onClick={() => setSubTab('encrypted')}
            className={`flex-1 py-3 text-center transition-colors flex items-center justify-center gap-1 ${
              subTab === 'encrypted'
                ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400'
                : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Lock className='w-3.5 h-3.5' />
            <span>Private E2EE</span>
          </button>
        )}
      </div>

      {userPosts.length === 0 ? (
        <div className='p-8 text-center text-sm text-slate-500 dark:text-slate-400'>
          No posts in this view yet.
        </div>
      ) : (
        userPosts.map((post) => (
          <PostCard
            key={post.id}
            post={post}
            currentUser={currentUser}
            authorProfile={allUsersByUid.get(post.authorUid)}
            privateKey={privateKey}
            liked={likedPostIds.has(post.id)}
            bookmarked={bookmarkedPostIds.has(post.id)}
            onSelectHashtag={onSelectHashtag}
            onSelectUser={onSelectUser}
            onToggleLike={onToggleLike}
            onToggleBookmark={onToggleBookmark}
            onReply={onReply}
            onRepost={onRepost}
            onUpdatePost={onUpdatePost}
            onDeletePost={onDeletePost}
          />
        ))
      )}
    </div>
  );
};
