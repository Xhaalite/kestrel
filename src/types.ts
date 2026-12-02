export type Timestamp =
  | number
  | string
  | Date
  | { toMillis(): number; toDate(): Date };

export const MAX_POST_LENGTH = 280;
export const MAX_BIO_LENGTH = 160;
export const MAX_DISPLAY_NAME_LENGTH = 50;
export const HANDLE_REGEX = /^[a-z0-9_]{3,30}$/;

export const MEDIA_LIMITS = {
  image: 5 * 1024 * 1024,
  audio: 10 * 1024 * 1024,
  video: 25 * 1024 * 1024,
} as const;

export type MediaType = 'none' | 'image' | 'audio' | 'video';
export type ThemeMode = 'light' | 'dark' | 'system';

export interface LinkMetadata {
  url: string;
  title: string;
  description: string;
  image: string;
}

export interface UserProfile {
  uid: string;
  handle: string;
  displayName: string;
  bio: string;
  avatarUrl: string;
  bannerUrl: string;
  publicKeyJwk: string;
  keyFingerprint: string;
  isDiscoverable: boolean;
  followersCount: number;
  followingCount: number;
  postsCount: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface UserVault {
  uid: string;
  email: string;
  encryptedPrivateKey: string;
  keySalt: string;
  keyIv: string;
  pushEnabled: boolean;
  theme: ThemeMode;
  updatedAt: Timestamp;
}

export interface PostItem {
  id: string;
  authorUid: string;
  authorHandle: string;
  authorName: string;
  authorAvatar: string;
  content: string;
  encryptionIv: string;
  isEncrypted: boolean;
  visibility: 'public' | 'private';
  hashtags: string[];
  mentions: string[];
  linkMetadata: LinkMetadata | null;
  mediaUrl: string;
  mediaType: MediaType;
  mediaName: string;
  mediaIv: string;
  parentPostId: string;
  repostOfId: string;
  likesCount: number;
  repliesCount: number;
  repostsCount: number;
  edited: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface FollowRecord {
  id: string;
  followerUid: string;
  followingUid: string;
  createdAt: Timestamp;
}

export interface ConversationThread {
  id: string;
  participants: [string, string];
  lastMessageCiphertext: string;
  lastMessageIv: string;
  lastSenderUid: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DirectMessage {
  id: string;
  convId: string;
  senderUid: string;
  recipientUid: string;
  ciphertext: string;
  iv: string;
  mediaUrl: string;
  mediaType: MediaType;
  mediaName: string;
  mediaIv: string;
  createdAt: Timestamp;
}

export type NotificationType =
  | 'mention'
  | 'reply'
  | 'like'
  | 'repost'
  | 'follow'
  | 'dm';

export interface AppNotification {
  id: string;
  recipientUid: string;
  actorUid: string;
  actorHandle: string;
  actorName: string;
  actorAvatar: string;
  type: NotificationType;
  postId: string;
  snippet: string;
  read: boolean;
  createdAt: Timestamp;
}

export type ActiveTab =
  | 'home'
  | 'explore'
  | 'notifications'
  | 'messages'
  | 'bookmarks'
  | 'profile'
  | 'sovereignty';
