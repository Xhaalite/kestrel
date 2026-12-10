import { encryptText, unwrapPrivateKeyWithPassphrase } from './crypto';
import { assertRecipientKeyVerified } from './keyVerification';
import {
  archiveIdentityKeys,
  createHybridContentKey,
  decryptEncryptedPayload,
  generateHybridIdentityKeyPair,
  serializePublicIdentity,
  isHybridIdentityPublicKey,
  migrateLegacyPrivateKey,
  replacePayloadIv,
  restoreEncryptedPayloadKey,
  serializePayloadIv,
  unwrapHybridPrivateKeyWithPassphrase,
  wrapHybridPrivateKeyWithPassphrase,
  type IdentityPrivateKey,
} from './hybridCrypto';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './api';
import { deleteRemoteMedia, uploadMediaFile } from './media';
import {
  HANDLE_REGEX,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_POST_LENGTH,
  type AppNotification,
  type ConversationThread,
  type DirectMessage,
  type LinkMetadata,
  type MediaType,
  type NotificationType,
  type PostItem,
  type ThemeMode,
  type UserProfile,
  type UserVault,
} from '../types';

export function makeId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export function extractHashtags(text: string): string[] {
  const matches = text.match(/#[a-zA-Z0-9_]{1,39}/g) || [];
  return Array.from(new Set(matches.map((tag) => tag.slice(1).toLowerCase()))).slice(0, 10);
}

export function extractMentions(text: string): string[] {
  const matches = text.match(/@[a-zA-Z0-9_]{3,30}/g) || [];
  return Array.from(new Set(matches.map((mention) => mention.slice(1).toLowerCase()))).slice(0, 10);
}

export function formatConversationId(uidA: string, uidB: string): string {
  return uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
}

export function sanitizeHandle(raw: string, fallbackUid: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  if (HANDLE_REGEX.test(cleaned)) return cleaned;
  return `user_${fallbackUid.slice(0, 8).toLowerCase()}`;
}

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const result = await apiGet<{ profile: UserProfile | null }>(
    `/api/profiles/${encodeURIComponent(uid)}`,
  );
  return result.profile;
}

export async function fetchUserVault(_uid: string): Promise<UserVault | null> {
  const result = await apiGet<{ vault: UserVault | null }>('/api/vault');
  return result.vault;
}

export async function registerAccountWithVault(params: {
  uid: string;
  email: string;
  displayName: string;
  handle: string;
  avatarUrl: string;
  passphrase: string;
  theme: ThemeMode;
}): Promise<{ profile: UserProfile; vault: UserVault; privateKey: IdentityPrivateKey }> {
  const cleanHandle = sanitizeHandle(params.handle, params.uid);
  const cleanName = (params.displayName.trim() || cleanHandle).slice(0, MAX_DISPLAY_NAME_LENGTH);
  const { privateKey, publicKeyJwk, keyFingerprint } = await generateHybridIdentityKeyPair();
  const wrapped = await wrapHybridPrivateKeyWithPassphrase(privateKey, params.passphrase);
  const result = await apiPost<{ profile: UserProfile; vault: UserVault }>('/api/account/profile', {
    displayName: cleanName,
    handle: cleanHandle,
    avatarUrl: params.avatarUrl.slice(0, 500),
    publicKeyJwk,
    keyFingerprint,
    encryptedPrivateKey: wrapped.encryptedPrivateKey,
    keySalt: wrapped.keySalt,
    keyIv: wrapped.keyIv,
    theme: params.theme,
  });
  return { ...result, privateKey };
}

export async function unlockVaultWithPassphrase(
  vault: UserVault,
  publicKeyJwk: string,
  passphrase: string,
): Promise<IdentityPrivateKey> {
  let privateKey: IdentityPrivateKey;
  if (isHybridIdentityPublicKey(publicKeyJwk)) {
    privateKey = await unwrapHybridPrivateKeyWithPassphrase(
      vault.encryptedPrivateKey,
      vault.keySalt,
      vault.keyIv,
      passphrase,
    );
    archiveIdentityKeys(privateKey, publicKeyJwk);
  } else {
    const legacyKey = await unwrapPrivateKeyWithPassphrase(
      vault.encryptedPrivateKey,
      vault.keySalt,
      vault.keyIv,
      passphrase,
    );
    privateKey = await migrateLegacyPrivateKey(
      await crypto.subtle.exportKey('jwk', legacyKey),
      publicKeyJwk,
    );
  }
  return privateKey;
}

export async function rotateIdentityKeys(
  profile: UserProfile,
  currentKey: IdentityPrivateKey,
  newPassphrase: string,
): Promise<{ profile: UserProfile; vault: UserVault; privateKey: IdentityPrivateKey }> {
  const previous = archiveIdentityKeys(currentKey, profile.publicKeyJwk);
  const { privateKey, publicKeyJwk, keyFingerprint } =
    await generateHybridIdentityKeyPair(previous);
  const wrapped = await wrapHybridPrivateKeyWithPassphrase(privateKey, newPassphrase);
  const result = await apiPut<{ profile: UserProfile; vault: UserVault }>('/api/account/keys', {
    previousPublicKey: profile.publicKeyJwk,
    publicKeyJwk,
    keyFingerprint,
    encryptedPrivateKey: wrapped.encryptedPrivateKey,
    keySalt: wrapped.keySalt,
    keyIv: wrapped.keyIv,
  });
  return { ...result, privateKey };
}

export async function updateUserProfile(
  _uid: string,
  updates: {
    displayName: string;
    handle: string;
    bio: string;
    avatarUrl: string;
    bannerUrl: string;
    isDiscoverable: boolean;
  },
): Promise<UserProfile> {
  const cleanHandle = updates.handle.trim().toLowerCase();
  if (!HANDLE_REGEX.test(cleanHandle))
    throw new Error('Handle must use 3-30 letters, numbers, or underscores.');
  const result = await apiPut<{ profile: UserProfile }>('/api/account/profile', {
    displayName: updates.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH),
    handle: cleanHandle,
    bio: updates.bio.trim().slice(0, MAX_BIO_LENGTH),
    avatarUrl: updates.avatarUrl.slice(0, 500),
    bannerUrl: updates.bannerUrl.slice(0, 500),
    isDiscoverable: updates.isDiscoverable,
  });
  return result.profile;
}

export async function updateVaultPreferences(
  _uid: string,
  updates: Partial<{ theme: ThemeMode; pushEnabled: boolean }>,
): Promise<void> {
  await apiPut('/api/account/vault', updates);
}

export async function createPost(params: {
  author: UserProfile;
  content: string;
  mediaFile: File | null;
  encryptPost: boolean;
  linkMetadata: LinkMetadata | null;
  privateKey: IdentityPrivateKey | null;
  parentPost?: PostItem | null;
  repostOf?: PostItem | null;
  allUsers: UserProfile[];
  onPushNotify?: (recipientUid: string, type: NotificationType, snippet: string) => void;
}): Promise<string> {
  const trimmed = params.content.trim();
  if (trimmed.length > MAX_POST_LENGTH) {
    throw new Error(`Posts cannot exceed ${MAX_POST_LENGTH} characters.`);
  }
  if (!trimmed && !params.mediaFile && !params.repostOf) throw new Error('Post cannot be empty.');

  let content = trimmed;
  let encryptionIv = '';
  let personalKey: CryptoKey | null = null;
  if (params.encryptPost) {
    if (!params.privateKey)
      throw new Error('Unlock your E2EE Vault before creating an encrypted private post.');
    const payload = await createHybridContentKey([
      { uid: params.author.uid, publicKeyJwk: serializePublicIdentity(params.privateKey) },
    ]);
    personalKey = payload.key;
    const encrypted = await encryptText(personalKey, trimmed || '[Encrypted media]');
    content = encrypted.ciphertext;
    encryptionIv = serializePayloadIv(encrypted.iv, payload.recipients);
  }

  let mediaUrl = '';
  let mediaType: MediaType = 'none';
  let mediaName = '';
  let mediaIv = '';
  if (params.mediaFile) {
    const uploaded = await uploadMediaFile(params.mediaFile, personalKey);
    mediaUrl = uploaded.url;
    mediaType = uploaded.mediaType;
    mediaName = uploaded.mediaName;
    mediaIv = uploaded.mediaIv;
  }

  const hashtags = params.encryptPost ? [] : extractHashtags(trimmed);
  const mentions = params.encryptPost ? [] : extractMentions(trimmed);
  const result = await apiPost<{ id: string }>('/api/posts', {
    content,
    encryptionIv,
    isEncrypted: params.encryptPost,
    hashtags,
    mentions,
    linkMetadata:
      params.encryptPost || !params.linkMetadata ? '' : JSON.stringify(params.linkMetadata),
    mediaUrl,
    mediaType,
    mediaName,
    mediaIv,
    parentPostId: params.parentPost?.id || '',
    repostOfId: params.repostOf?.id || '',
  });

  if (
    !params.encryptPost &&
    params.parentPost &&
    params.parentPost.authorUid !== params.author.uid
  ) {
    params.onPushNotify?.(params.parentPost.authorUid, 'reply', trimmed.slice(0, 140));
  }
  if (!params.encryptPost && params.repostOf && params.repostOf.authorUid !== params.author.uid) {
    params.onPushNotify?.(params.repostOf.authorUid, 'repost', trimmed.slice(0, 140));
  }
  for (const mention of mentions) {
    const target = params.allUsers.find((user) => user.handle === mention);
    if (target && target.uid !== params.author.uid)
      params.onPushNotify?.(target.uid, 'mention', trimmed.slice(0, 140));
  }
  return result.id;
}

export async function updatePostContent(
  post: PostItem,
  newPlaintext: string,
  author: UserProfile,
  privateKey: IdentityPrivateKey | null,
): Promise<void> {
  const trimmed = newPlaintext.trim();
  if (trimmed.length > MAX_POST_LENGTH)
    throw new Error(`Posts cannot exceed ${MAX_POST_LENGTH} characters.`);
  if (!trimmed && post.mediaType === 'none' && !post.repostOfId)
    throw new Error('Post cannot be empty.');

  let content = trimmed;
  let encryptionIv = '';
  if (post.isEncrypted) {
    if (!privateKey) throw new Error('Unlock your E2EE Vault to edit encrypted posts.');
    const restored = await restoreEncryptedPayloadKey(
      privateKey,
      author.uid,
      author.publicKeyJwk,
      post.encryptionIv,
    );
    const encrypted = await encryptText(restored.key, trimmed);
    content = encrypted.ciphertext;
    encryptionIv = replacePayloadIv(post.encryptionIv, encrypted.iv);
  }
  await apiPut(`/api/posts/${encodeURIComponent(post.id)}`, {
    content,
    encryptionIv,
    isEncrypted: post.isEncrypted,
    hashtags: post.isEncrypted ? [] : extractHashtags(trimmed),
    mentions: post.isEncrypted ? [] : extractMentions(trimmed),
  });
}

export async function deletePostItem(post: PostItem, _author: UserProfile): Promise<void> {
  await apiDelete(`/api/posts/${encodeURIComponent(post.id)}`);
  if (post.mediaUrl) await deleteRemoteMedia(post.mediaUrl);
}

export async function toggleLikePost(
  post: PostItem,
  actor: UserProfile,
  currentlyLiked: boolean,
  onPushNotify?: (recipientUid: string, type: NotificationType, snippet: string) => void,
): Promise<void> {
  await apiPost(`/api/posts/${encodeURIComponent(post.id)}/like`, { liked: !currentlyLiked });
  if (!currentlyLiked && post.authorUid !== actor.uid) {
    onPushNotify?.(post.authorUid, 'like', post.isEncrypted ? '' : post.content.slice(0, 140));
  }
}

export async function toggleBookmarkPost(
  _uid: string,
  postId: string,
  currentlyBookmarked: boolean,
): Promise<void> {
  await apiPost(`/api/posts/${encodeURIComponent(postId)}/bookmark`, {
    bookmarked: !currentlyBookmarked,
  });
}

export async function toggleFollowUser(
  _actor: UserProfile,
  target: UserProfile,
  currentlyFollowing: boolean,
  onPushNotify?: (recipientUid: string, type: NotificationType, snippet: string) => void,
): Promise<void> {
  await apiPost(`/api/follows/${encodeURIComponent(target.uid)}`, {
    following: !currentlyFollowing,
  });
  if (!currentlyFollowing) onPushNotify?.(target.uid, 'follow', '');
}

export async function sendEncryptedDirectMessage(params: {
  sender: UserProfile;
  recipient: UserProfile;
  senderPrivateKey: IdentityPrivateKey;
  plaintext: string;
  mediaFile: File | null;
  existingConversation?: ConversationThread | null;
  onPushNotify?: (recipientUid: string, type: NotificationType, snippet: string) => void;
}): Promise<void> {
  const trimmed = params.plaintext.trim();
  if (!trimmed && !params.mediaFile) throw new Error('Enter a message or attach a file.');
  await assertRecipientKeyVerified(params.recipient.uid, params.recipient.publicKeyJwk);
  const payload = await createHybridContentKey([
    { uid: params.sender.uid, publicKeyJwk: serializePublicIdentity(params.senderPrivateKey) },
    { uid: params.recipient.uid, publicKeyJwk: params.recipient.publicKeyJwk },
  ]);
  const encrypted = await encryptText(
    payload.key,
    trimmed || `[${params.mediaFile?.name || 'Attachment'}]`,
  );
  let mediaUrl = '';
  let mediaType: MediaType = 'none';
  let mediaName = '';
  let mediaIv = '';
  if (params.mediaFile) {
    const uploaded = await uploadMediaFile(params.mediaFile, payload.key);
    mediaUrl = uploaded.url;
    mediaType = uploaded.mediaType;
    mediaName = uploaded.mediaName;
    mediaIv = uploaded.mediaIv;
  }
  await apiPost(`/api/conversations/${encodeURIComponent(params.recipient.uid)}/messages`, {
    ciphertext: encrypted.ciphertext,
    iv: serializePayloadIv(encrypted.iv, payload.recipients),
    mediaUrl,
    mediaType,
    mediaName,
    mediaIv,
  });
  params.onPushNotify?.(params.recipient.uid, 'dm', 'New encrypted direct message');
}

export async function deleteDirectMessage(convId: string, messageId: string): Promise<void> {
  await apiDelete(
    `/api/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}`,
  );
}

export async function fetchConversationMessages(convId: string): Promise<DirectMessage[]> {
  const result = await apiGet<{ messages: DirectMessage[] }>(
    `/api/conversations/${encodeURIComponent(convId)}/messages`,
  );
  return result.messages;
}

export async function markNotificationRead(notifId: string): Promise<void> {
  await apiPatch(`/api/notifications/${encodeURIComponent(notifId)}`, { read: true });
}

export async function markAllNotificationsRead(_notifications: AppNotification[]): Promise<void> {
  await apiPatch('/api/notifications/read-all', {});
}

function toIsoDate(value: unknown): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export async function exportSovereignDataArchive(params: {
  profile: UserProfile;
  vault: UserVault;
  privateKey: IdentityPrivateKey | null;
  usersByUid: Map<string, UserProfile>;
}): Promise<Record<string, unknown>> {
  const { profile, vault, privateKey, usersByUid } = params;
  const result = await apiGet<{
    posts: PostItem[];
    bookmarks: { post_id: string; created_at: number }[];
    directMessages: {
      conversationId: string;
      peerHandle: string;
      messages: (DirectMessage & { ciphertext: string; iv: string })[];
    }[];
  }>('/api/account/export');

  const posts = await Promise.all(
    result.posts.map(async (post) => {
      let decryptedContent = post.content;
      if (post.isEncrypted && privateKey && post.encryptionIv) {
        try {
          const result = await decryptEncryptedPayload(
            privateKey,
            profile.uid,
            profile.publicKeyJwk,
            post.content,
            post.encryptionIv,
          );
          decryptedContent = result.plaintext;
        } catch {
          decryptedContent = '[Locked encrypted payload]';
        }
      }
      return {
        ...post,
        decryptedContent,
        createdAt: toIsoDate(post.createdAt),
        updatedAt: toIsoDate(post.updatedAt),
      };
    }),
  );

  const conversations = await Promise.all(
    result.directMessages.map(async (conversation) => {
      const peer = Array.from(usersByUid.values()).find(
        (user) => user.handle === conversation.peerHandle,
      );
      const messages = await Promise.all(
        conversation.messages.map(async (message) => {
          let plaintext = '[Encrypted]';
          if (privateKey && peer?.publicKeyJwk) {
            try {
              const result = await decryptEncryptedPayload(
                privateKey,
                profile.uid,
                peer.publicKeyJwk,
                message.ciphertext,
                message.iv,
              );
              plaintext = result.plaintext;
            } catch {
              plaintext = '[Unable to decrypt]';
            }
          }
          return {
            id: message.id,
            senderUid: message.senderUid,
            recipientUid: message.recipientUid,
            plaintext,
            mediaUrl: message.mediaUrl,
            mediaType: message.mediaType,
            createdAt: toIsoDate(message.createdAt),
          };
        }),
      );
      return {
        conversationId: conversation.conversationId,
        peerHandle: conversation.peerHandle,
        messages,
      };
    }),
  );

  return {
    exportedAt: new Date().toISOString(),
    platform: 'Kestrel',
    sovereigntyNotice: 'Complete portable archive owned by the account holder.',
    profile: {
      uid: profile.uid,
      handle: profile.handle,
      displayName: profile.displayName,
      bio: profile.bio,
      keyFingerprint: profile.keyFingerprint,
      publicKeyJwk: JSON.parse(profile.publicKeyJwk || '{}'),
    },
    vaultMeta: { email: vault.email, theme: vault.theme, pushEnabled: vault.pushEnabled },
    posts,
    bookmarks: result.bookmarks.map((bookmark) => ({
      uid: profile.uid,
      postId: bookmark.post_id,
      createdAt: toIsoDate(bookmark.created_at),
    })),
    directMessages: conversations,
  };
}

export async function purgeEntireAccount(): Promise<void> {
  await apiDelete('/api/account');
}
