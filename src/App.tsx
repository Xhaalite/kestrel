import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEventHandler } from 'react';
import { Lock } from 'lucide-react';
import { AuthOnboarding } from './components/AuthOnboarding';
import { BookmarksView } from './components/BookmarksView';
import { ComposePostModal } from './components/ComposePostModal';
import { DiscoveryRail } from './components/DiscoveryRail';
import { DirectMessagesView } from './components/DirectMessagesView';
import { ExploreView } from './components/ExploreView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomeTimeline } from './components/HomeTimeline';
import { MainNavigation } from './components/MainNavigation';
import { NotificationToast } from './components/NotificationToast';
import { NotificationsView } from './components/NotificationsView';
import { PostThreadModal } from './components/PostThreadModal';
import { type PostFeedActions } from './components/PostFeed';
import { ProfileView } from './components/ProfileView';
import { SovereigntyView } from './components/SovereigntyView';
import { UnlockVaultModal } from './components/UnlockVaultModal';
import { isHybridIdentityPublicKey, type IdentityPrivateKey } from './lib/hybridCrypto';
import { apiGet, apiPost } from './lib/api';
import { triggerBrowserPushNotification } from './lib/notifications';
import {
  createPost,
  deletePostItem,
  markAllNotificationsRead,
  markNotificationRead,
  registerAccountWithVault,
  rotateIdentityKeys,
  toggleBookmarkPost,
  toggleFollowUser,
  toggleLikePost,
  unlockVaultWithPassphrase,
  updatePostContent,
  updateVaultPreferences,
} from './lib/socialApi';
import type { AuthAccount } from './components/AuthOnboarding';
import type {
  ActiveTab,
  AppNotification,
  ConversationThread,
  MediaType,
  NotificationType,
  PostItem,
  ThemeMode,
  UserProfile,
  UserVault,
} from './types';

function timestampMillis(value: UserProfile['createdAt']): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return new Date(value).getTime();
  if (value instanceof Date) return value.getTime();
  return value.toMillis();
}

function KestrelApp() {
  const [authReady, setAuthReady] = useState(false);
  const [accountUser, setAccountUser] = useState<AuthAccount | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [vault, setVault] = useState<UserVault | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [unlockedIdentity, setUnlockedIdentity] = useState<{
    account: AuthAccount;
    publicKey: string;
    key: IdentityPrivateKey;
  } | null>(null);
  const privateKey =
    unlockedIdentity &&
    unlockedIdentity.account === accountUser &&
    currentUser?.uid === accountUser?.uid &&
    unlockedIdentity.publicKey === currentUser?.publicKeyJwk
      ? unlockedIdentity.key
      : null;
  const [showUnlockPrompt, setShowUnlockPrompt] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [theme, setTheme] = useState<ThemeMode>('light');

  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [feedFilter, setFeedFilter] = useState<'all' | 'following' | 'media' | 'encrypted'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<'all' | Exclude<MediaType, 'none'>>('all');
  const [activeHashtag, setActiveHashtag] = useState<string | null>(null);
  const [viewedProfileUid, setViewedProfileUid] = useState<string | null>(null);
  const [dmPeerUid, setDmPeerUid] = useState<string | null>(null);

  const [composeModalOpen, setComposeModalOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<PostItem | null>(null);
  const [repostTarget, setRepostTarget] = useState<PostItem | null>(null);
  const [threadPost, setThreadPost] = useState<PostItem | null>(null);

  const [publicPosts, setPublicPosts] = useState<PostItem[]>([]);
  const [privatePosts, setPrivatePosts] = useState<PostItem[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [followingSet, setFollowingSet] = useState<Set<string>>(new Set());
  const [bookmarkedSet, setBookmarkedSet] = useState<Set<string>>(new Set());
  const [likedSet, setLikedSet] = useState<Set<string>>(new Set());
  const [conversations, setConversations] = useState<ConversationThread[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const [onlineUids, setOnlineUids] = useState<Set<string>>(new Set());
  const [typingByConv, setTypingByConv] = useState<Record<string, boolean>>({});
  const [toastAlert, setToastAlert] = useState<{ title: string; body: string } | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const pushEnabledRef = useRef(false);
  pushEnabledRef.current = Boolean(vault?.pushEnabled);

  useEffect(() => {
    const root = document.documentElement;
    const prefersDark =
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const shouldDark = theme === 'dark' || (theme === 'system' && prefersDark);
    root.classList.toggle('dark', shouldDark);
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (currentUser && vault) {
      void updateVaultPreferences(currentUser.uid, { theme: next });
    }
  }, [theme, currentUser, vault]);

  const handleSetThemeMode = useCallback(
    (mode: ThemeMode) => {
      setTheme(mode);
      if (currentUser && vault) {
        void updateVaultPreferences(currentUser.uid, { theme: mode });
      }
    },
    [currentUser, vault],
  );

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      try {
        const result = await apiGet<{ user: AuthAccount }>('/api/auth/session');
        if (active) setAccountUser(result.user);
      } catch (error) {
        if (active && !(error instanceof Error && 'status' in error && error.status === 401)) {
          setAuthError(error instanceof Error ? error.message : 'Unable to restore your session.');
        }
        if (active) setAccountUser(null);
      } finally {
        if (active) setAuthReady(true);
      }
    };
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!authReady || !accountUser) {
      if (!accountUser) {
        setCurrentUser(null);
        setVault(null);
        setUnlockedIdentity(null);
        setNeedsRegistration(false);
        setPublicPosts([]);
        setPrivatePosts([]);
        setAllUsers([]);
        setFollowingSet(new Set());
        setBookmarkedSet(new Set());
        setLikedSet(new Set());
        setConversations([]);
        setNotifications([]);
      }
      return;
    }

    let active = true;
    let firstLoad = true;
    const refresh = async () => {
      try {
        const state = await apiGet<{
          profile: UserProfile | null;
          vault?: UserVault | null;
          profiles?: UserProfile[];
          posts?: PostItem[];
          follows?: string[];
          bookmarks?: string[];
          likes?: string[];
          conversations?: ConversationThread[];
          notifications?: AppNotification[];
        }>('/api/state');
        if (!active) return;
        if (!state.profile || !state.vault) {
          setNeedsRegistration(true);
          setCurrentUser(null);
          setVault(null);
          return;
        }
        setNeedsRegistration(false);
        setCurrentUser(state.profile);
        setVault(state.vault);
        setTheme(state.vault.theme || 'light');
        setAllUsers(state.profiles || []);
        setPublicPosts((state.posts || []).filter((post) => post.visibility === 'public'));
        setPrivatePosts(
          (state.posts || []).filter(
            (post) => post.visibility === 'private' && post.authorUid === accountUser.uid,
          ),
        );
        setFollowingSet(new Set(state.follows || []));
        setBookmarkedSet(new Set(state.bookmarks || []));
        setLikedSet(new Set(state.likes || []));
        setConversations(state.conversations || []);

        const items = state.notifications || [];
        if (!firstLoad) {
          for (const item of items) {
            if (!item.read && !seenNotifIdsRef.current.has(item.id)) {
              const title =
                item.type === 'dm'
                  ? `Encrypted DM from @${item.actorHandle}`
                  : item.type === 'mention'
                    ? `@${item.actorHandle} mentioned you`
                    : item.type === 'reply'
                      ? `@${item.actorHandle} replied`
                      : item.type === 'follow'
                        ? `@${item.actorHandle} followed you`
                        : `@${item.actorHandle} ${item.type}d your post`;
              const body = item.snippet || 'Open Kestrel to view';
              setToastAlert({ title, body });
              if (pushEnabledRef.current) triggerBrowserPushNotification(title, body);
            }
          }
        }
        items.forEach((item) => seenNotifIdsRef.current.add(item.id));
        setNotifications(items);
        firstLoad = false;
        setAuthError(null);
      } catch (error) {
        if (active)
          setAuthError(error instanceof Error ? error.message : 'Unable to load account data.');
      } finally {
        if (active) setProfileLoading(false);
      }
    };
    setProfileLoading(true);
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [authReady, accountUser?.uid]);

  useEffect(() => {
    if (!accountUser || !currentUser) return;
    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connectWs = () => {
      if (!active) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
          if (msg.type === 'presence' && Array.isArray(msg.onlineUids)) {
            setOnlineUids(
              new Set(msg.onlineUids.filter((x): x is string => typeof x === 'string')),
            );
          } else if (msg.type === 'typing' && typeof msg.convId === 'string') {
            setTypingByConv((prev) => ({ ...prev, [msg.convId as string]: Boolean(msg.isTyping) }));
          } else if (msg.type === 'notify') {
            const actorName = typeof msg.actorName === 'string' ? msg.actorName : 'Someone';
            const notifType = typeof msg.notifType === 'string' ? msg.notifType : 'activity';
            const snippet = typeof msg.snippet === 'string' ? msg.snippet : '';
            const title =
              notifType === 'dm'
                ? `New encrypted message from ${actorName}`
                : notifType === 'mention'
                  ? `${actorName} mentioned you`
                  : `${actorName}: ${notifType}`;
            setToastAlert({ title, body: snippet || 'Tap to view' });
            if (vault?.pushEnabled) {
              triggerBrowserPushNotification(title, snippet || 'Open Kestrel');
            }
          }
        } catch {
          console.warn('Ignoring malformed WebSocket message.');
        }
      };

      ws.onclose = () => {
        if (active) {
          reconnectTimer = setTimeout(() => void connectWs(), 3500);
        }
      };
    };

    void connectWs();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [accountUser?.uid, currentUser?.uid, vault?.pushEnabled]);

  useEffect(() => {
    if (!toastAlert) return;
    const t = setTimeout(() => setToastAlert(null), 5000);
    return () => clearTimeout(t);
  }, [toastAlert]);

  const allPosts = useMemo(() => {
    const byId = new Map<string, PostItem>();
    for (const p of publicPosts) byId.set(p.id, p);
    for (const p of privatePosts) byId.set(p.id, p);
    return Array.from(byId.values()).sort((a, b) => {
      const ta = timestampMillis(a.createdAt);
      const tb = timestampMillis(b.createdAt);
      return tb - ta;
    });
  }, [publicPosts, privatePosts]);

  const allUsersByUid = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const u of allUsers) map.set(u.uid, u);
    if (currentUser) map.set(currentUser.uid, currentUser);
    return map;
  }, [allUsers, currentUser]);

  const postsById = useMemo(() => {
    const map = new Map<string, PostItem>();
    for (const p of allPosts) map.set(p.id, p);
    return map;
  }, [allPosts]);

  const trendingHashtags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of publicPosts) {
      for (const tag of p.hashtags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [publicPosts]);

  const sendPushViaWs = useCallback(
    (recipientUid: string, notifType: NotificationType, snippet: string) => {
      if (wsRef.current?.readyState === WebSocket.OPEN && currentUser) {
        wsRef.current.send(
          JSON.stringify({
            type: 'notify',
            recipientUid,
            actorName: currentUser.displayName,
            notifType,
            snippet,
          }),
        );
      }
    },
    [currentUser],
  );

  const sendTypingViaWs = useCallback((recipientUid: string, convId: string, isTyping: boolean) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'typing',
          recipientUid,
          convId,
          isTyping,
        }),
      );
    }
  }, []);

  const handleLogin = async (email: string, password: string) => {
    setAuthError(null);
    try {
      const result = await apiPost<{ user: AuthAccount }>('/api/auth/login', { email, password });
      setAccountUser(result.user);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Sign in failed.');
    }
  };

  const handleRegister = async (email: string, password: string) => {
    setAuthError(null);
    try {
      const result = await apiPost<{ user: AuthAccount }>('/api/auth/register', {
        email,
        password,
      });
      setAccountUser(result.user);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Account registration failed.');
    }
  };

  const handleCompleteRegistration = async (params: {
    displayName: string;
    handle: string;
    passphrase: string;
  }) => {
    if (!accountUser) return;
    const res = await registerAccountWithVault({
      uid: accountUser.uid,
      email: accountUser.email,
      displayName: params.displayName,
      handle: params.handle,
      avatarUrl: '',
      passphrase: params.passphrase,
      theme,
    });
    setCurrentUser(res.profile);
    setVault(res.vault);
    setUnlockedIdentity({
      account: accountUser,
      publicKey: res.profile.publicKeyJwk,
      key: res.privateKey,
    });
    setNeedsRegistration(false);
  };

  const handleUnlockVault = async (passphrase: string) => {
    if (!accountUser || !vault || !currentUser) return;
    const key = await unlockVaultWithPassphrase(vault, currentUser.publicKeyJwk, passphrase);
    setUnlockedIdentity({ account: accountUser, publicKey: currentUser.publicKeyJwk, key });
    setShowUnlockPrompt(false);
    setUnlockPin('');
    setUnlockError(null);
  };

  const handleRekeyIdentity = async (oldPassphrase: string, newPassphrase: string) => {
    if (!accountUser || !vault || !currentUser) return;
    const oldIdentity = await unlockVaultWithPassphrase(
      vault,
      currentUser.publicKeyJwk,
      oldPassphrase,
    );
    const result = await rotateIdentityKeys(currentUser, oldIdentity, newPassphrase);
    setCurrentUser(result.profile);
    setAllUsers((users) =>
      users.map((user) => (user.uid === result.profile.uid ? result.profile : user)),
    );
    setVault(result.vault);
    setUnlockedIdentity({
      account: accountUser,
      publicKey: result.profile.publicKeyJwk,
      key: result.privateKey,
    });
  };

  const handleSignOut = async () => {
    await apiPost('/api/auth/logout', {});
    setAccountUser(null);
    setAuthError(null);
  };

  const handleSelectHashtag = (tag: string) => {
    setActiveHashtag(tag.toLowerCase());
    setActiveTab('explore');
  };

  const handleSelectUser = (uidOrHandle: string) => {
    const clean = uidOrHandle.toLowerCase();
    const match =
      allUsersByUid.get(uidOrHandle) ||
      allUsers.find((u) => u.handle === clean) ||
      (currentUser?.handle === clean ? currentUser : undefined);
    if (match) {
      setViewedProfileUid(match.uid);
      setActiveTab('profile');
    }
  };

  const handleOpenQuotedPost = useCallback(
    (quotedPost: PostItem) => {
      setThreadPost(postsById.get(quotedPost.id) ?? quotedPost);
    },
    [postsById],
  );

  const handleToggleLike = async (post: PostItem) => {
    if (!currentUser) return;
    const wasLiked = likedSet.has(post.id);
    setLikedSet((prev) => {
      const next = new Set(prev);
      if (wasLiked) next.delete(post.id);
      else next.add(post.id);
      return next;
    });
    try {
      await toggleLikePost(post, currentUser, wasLiked, sendPushViaWs);
    } catch {
      setLikedSet((prev) => {
        const next = new Set(prev);
        if (wasLiked) next.add(post.id);
        else next.delete(post.id);
        return next;
      });
    }
  };

  const handleToggleBookmark = async (post: PostItem) => {
    if (!currentUser) return;
    const wasBookmarked = bookmarkedSet.has(post.id);
    await toggleBookmarkPost(currentUser.uid, post.id, wasBookmarked);
  };

  const handleToggleFollow = async (target: UserProfile) => {
    if (!currentUser) return;
    const wasFollowing = followingSet.has(target.uid);
    await toggleFollowUser(currentUser, target, wasFollowing, sendPushViaWs);
  };

  const unreadNotifCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  );
  const unreadDmNotifCount = useMemo(
    () => notifications.filter((n) => !n.read && n.type === 'dm').length,
    [notifications],
  );

  const homeFeedPosts = useMemo(() => {
    return allPosts.filter((p) => {
      if (p.parentPostId) return false;
      if (feedFilter === 'following') {
        return (
          !p.isEncrypted && (followingSet.has(p.authorUid) || p.authorUid === currentUser?.uid)
        );
      }
      if (feedFilter === 'media') {
        return !p.isEncrypted && p.mediaType !== 'none';
      }
      if (feedFilter === 'encrypted') {
        return p.isEncrypted && p.authorUid === currentUser?.uid;
      }
      return !p.isEncrypted;
    });
  }, [allPosts, feedFilter, followingSet, currentUser?.uid]);

  const explorePosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return publicPosts.filter((p) => {
      if (mediaFilter !== 'all' && p.mediaType !== mediaFilter) return false;
      if (activeHashtag && !p.hashtags.includes(activeHashtag)) return false;
      if (!q) return true;
      const cleanQ = q.replace(/^[#@]/, '');
      return (
        p.content.toLowerCase().includes(q) ||
        p.authorHandle.toLowerCase().includes(cleanQ) ||
        p.authorName.toLowerCase().includes(q) ||
        p.hashtags.some((t) => t.includes(cleanQ))
      );
    });
  }, [publicPosts, searchQuery, mediaFilter, activeHashtag]);

  const exploreUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/^@/, '');
    if (!q) return [];
    return allUsers.filter(
      (u) =>
        u.handle.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.bio.toLowerCase().includes(q),
    );
  }, [allUsers, searchQuery]);

  const bookmarkedPosts = useMemo(
    () => allPosts.filter((p) => bookmarkedSet.has(p.id)),
    [allPosts, bookmarkedSet],
  );

  const threadReplies = useMemo(() => {
    if (!threadPost) return [];
    return allPosts
      .filter((p) => p.parentPostId === threadPost.id)
      .sort((a, b) => timestampMillis(a.createdAt) - timestampMillis(b.createdAt));
  }, [allPosts, threadPost]);

  if (!authReady || profileLoading) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#090D16] flex items-center justify-center">
        <div className="text-sm font-medium text-slate-500 dark:text-slate-400">
          Loading Kestrel...
        </div>
      </div>
    );
  }

  const requiresKeyRekey = Boolean(
    currentUser && !isHybridIdentityPublicKey(currentUser.publicKeyJwk),
  );

  if (!accountUser || needsRegistration || !currentUser || !vault || requiresKeyRekey) {
    return (
      <AuthOnboarding
        accountUser={accountUser}
        needsRegistration={needsRegistration}
        requiresKeyRekey={requiresKeyRekey}
        vault={vault}
        authError={authError}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onLogin={handleLogin}
        onRegister={handleRegister}
        onCompleteRegistration={handleCompleteRegistration}
        onUnlockVault={handleUnlockVault}
        onRekeyIdentity={handleRekeyIdentity}
        onSignOut={handleSignOut}
      />
    );
  }

  const viewedProfile = (viewedProfileUid && allUsersByUid.get(viewedProfileUid)) || currentUser;

  const postFeedContext = { allUsersByUid, postsById };
  const postFeedActions: PostFeedActions = {
    onSelectHashtag: handleSelectHashtag,
    onSelectUser: handleSelectUser,
    onToggleLike: handleToggleLike,
    onToggleBookmark: handleToggleBookmark,
    onReply: (post) => {
      setReplyTarget(post);
      setRepostTarget(null);
      setComposeModalOpen(true);
    },
    onRepost: (post) => {
      setRepostTarget(post);
      setReplyTarget(null);
      setComposeModalOpen(true);
    },
    onUpdatePost: async (post, content) => {
      await updatePostContent(post, content, currentUser, privateKey);
    },
    onDeletePost: async (post) => {
      await deletePostItem(post, currentUser);
    },
    onOpenThread: setThreadPost,
    onOpenQuotedPost: handleOpenQuotedPost,
  };

  const handleOpenNotification = (notification: AppNotification) => {
    if (!notification.read) void markNotificationRead(notification.id);
    if (notification.type === 'dm') {
      setDmPeerUid(notification.actorUid);
      setActiveTab('messages');
    } else if (notification.postId) {
      const post = postsById.get(notification.postId);
      if (post) setThreadPost(post);
      else handleSelectUser(notification.actorUid);
    } else {
      handleSelectUser(notification.actorUid);
    }
  };

  const handleCompose = () => {
    setReplyTarget(null);
    setRepostTarget(null);
    setComposeModalOpen(true);
  };

  const handleCancelCompose = () => {
    setComposeModalOpen(false);
    setReplyTarget(null);
    setRepostTarget(null);
  };

  const handleUnlockSubmit: FormEventHandler<HTMLFormElement> = async (event) => {
    event.preventDefault();
    setUnlockError(null);
    try {
      await handleUnlockVault(unlockPin);
    } catch {
      setUnlockError('Incorrect Vault passphrase.');
    }
  };

  return (
    <div className="min-h-screen bg-white dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      {toastAlert && (
        <NotificationToast
          title={toastAlert.title}
          body={toastAlert.body}
          onClose={() => setToastAlert(null)}
        />
      )}

      <div className="max-w-7xl mx-auto flex justify-center">
        <MainNavigation
          currentUser={currentUser}
          activeTab={activeTab}
          theme={theme}
          unreadNotifCount={unreadNotifCount}
          unreadDmNotifCount={unreadDmNotifCount}
          onToggleTheme={handleToggleTheme}
          onSelectTab={setActiveTab}
          onSelectOwnProfile={() => {
            setViewedProfileUid(currentUser.uid);
            setActiveTab('profile');
          }}
          onCompose={handleCompose}
          onSignOut={() => void handleSignOut()}
        />

        <main className="w-full max-w-[640px] min-h-screen pb-20 md:pb-8 md:border-x border-slate-200 dark:border-slate-800">
          {!privateKey && (
            <div className="px-4 py-2.5 bg-blue-50/80 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-900/50 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-blue-900 dark:text-blue-200">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Your E2EE Vault is locked on this device. Unlock to read encrypted DMs and private
                  posts.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowUnlockPrompt(true)}
                className="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shrink-0"
              >
                Unlock
              </button>
            </div>
          )}

          {activeTab === 'home' && (
            <HomeTimeline
              posts={homeFeedPosts}
              currentUser={currentUser}
              privateKey={privateKey}
              feedFilter={feedFilter}
              onFeedFilterChange={setFeedFilter}
              onSubmitPost={async ({ content, mediaFile, encryptPost, linkMetadata }) => {
                await createPost({
                  author: currentUser,
                  content,
                  mediaFile,
                  encryptPost,
                  linkMetadata,
                  privateKey,
                  allUsers,
                  onPushNotify: sendPushViaWs,
                });
              }}
              feedContext={postFeedContext}
              feedActions={postFeedActions}
              likedPostIds={likedSet}
              bookmarkedPostIds={bookmarkedSet}
            />
          )}

          {activeTab === 'explore' && (
            <ExploreView
              posts={explorePosts}
              users={exploreUsers}
              currentUser={currentUser}
              privateKey={privateKey}
              searchQuery={searchQuery}
              mediaFilter={mediaFilter}
              activeHashtag={activeHashtag}
              trendingHashtags={trendingHashtags}
              followingSet={followingSet}
              likedPostIds={likedSet}
              bookmarkedPostIds={bookmarkedSet}
              feedContext={postFeedContext}
              feedActions={postFeedActions}
              onSearchChange={setSearchQuery}
              onMediaFilterChange={setMediaFilter}
              onClearHashtag={() => setActiveHashtag(null)}
              onSelectHashtag={setActiveHashtag}
              onSelectUser={handleSelectUser}
              onToggleFollow={(user) => void handleToggleFollow(user)}
            />
          )}

          {activeTab === 'notifications' && (
            <NotificationsView
              notifications={notifications}
              unreadCount={unreadNotifCount}
              onMarkAllRead={() => void markAllNotificationsRead(notifications)}
              onOpenNotification={handleOpenNotification}
            />
          )}

          {activeTab === 'messages' && (
            <DirectMessagesView
              currentUser={currentUser}
              privateKey={privateKey}
              allUsers={allUsers}
              conversations={conversations}
              initialPeerUid={dmPeerUid}
              onlineUids={onlineUids}
              typingByConv={typingByConv}
              onSendTyping={sendTypingViaWs}
              onPushNotify={sendPushViaWs}
              onRequestUnlock={() => setShowUnlockPrompt(true)}
            />
          )}

          {activeTab === 'bookmarks' && (
            <BookmarksView
              posts={bookmarkedPosts}
              currentUser={currentUser}
              privateKey={privateKey}
              likedPostIds={likedSet}
              bookmarkedPostIds={bookmarkedSet}
              {...postFeedContext}
              actions={postFeedActions}
            />
          )}

          {activeTab === 'profile' && (
            <ProfileView
              viewedUser={viewedProfile}
              currentUser={currentUser}
              posts={allPosts}
              allUsersByUid={allUsersByUid}
              privateKey={privateKey}
              isFollowing={followingSet.has(viewedProfile.uid)}
              likedPostIds={likedSet}
              bookmarkedPostIds={bookmarkedSet}
              onToggleFollow={handleToggleFollow}
              onStartDm={(uid) => {
                setDmPeerUid(uid);
                setActiveTab('messages');
              }}
              onSelectHashtag={handleSelectHashtag}
              onSelectUser={handleSelectUser}
              onToggleLike={handleToggleLike}
              onToggleBookmark={handleToggleBookmark}
              onReply={postFeedActions.onReply}
              onRepost={postFeedActions.onRepost}
              onUpdatePost={postFeedActions.onUpdatePost}
              onDeletePost={postFeedActions.onDeletePost}
              onProfileUpdated={(profile) => {
                setCurrentUser(profile);
                setAllUsers((users) =>
                  users.map((user) => (user.uid === profile.uid ? profile : user)),
                );
              }}
            />
          )}

          {activeTab === 'sovereignty' && (
            <SovereigntyView
              profile={currentUser}
              vault={vault}
              privateKey={privateKey}
              usersByUid={allUsersByUid}
              theme={theme}
              onChangeTheme={handleSetThemeMode}
              onKeysRotated={(newProfile, newVault, newKey) => {
                setCurrentUser(newProfile);
                setAllUsers((users) =>
                  users.map((user) => (user.uid === newProfile.uid ? newProfile : user)),
                );
                setVault(newVault);
                setUnlockedIdentity({
                  account: accountUser,
                  publicKey: newProfile.publicKeyJwk,
                  key: newKey,
                });
              }}
              onRequestUnlock={() => setShowUnlockPrompt(true)}
              onLockLocalKey={() => setUnlockedIdentity(null)}
            />
          )}
        </main>

        <DiscoveryRail
          searchQuery={searchQuery}
          trendingHashtags={trendingHashtags}
          allUsers={allUsers}
          currentUser={currentUser}
          followingSet={followingSet}
          privateKeyUnlocked={Boolean(privateKey)}
          keyFingerprint={currentUser.keyFingerprint}
          onSearchChange={(query) => {
            setSearchQuery(query);
            if (activeTab !== 'explore' && query.trim()) setActiveTab('explore');
          }}
          onSelectHashtag={handleSelectHashtag}
          onSelectUser={handleSelectUser}
          onToggleFollow={(user) => void handleToggleFollow(user)}
          onManageVault={() =>
            privateKey ? setActiveTab('sovereignty') : setShowUnlockPrompt(true)
          }
        />
      </div>

      {composeModalOpen && (
        <ComposePostModal
          currentUser={currentUser}
          privateKey={privateKey}
          replyTarget={replyTarget}
          repostTarget={repostTarget}
          onCancel={handleCancelCompose}
          onSubmit={async ({ content, mediaFile, encryptPost, linkMetadata }) => {
            await createPost({
              author: currentUser,
              content,
              mediaFile,
              encryptPost,
              linkMetadata,
              privateKey,
              parentPost: replyTarget,
              repostOf: repostTarget,
              allUsers,
              onPushNotify: sendPushViaWs,
            });
          }}
        />
      )}

      {threadPost && (
        <PostThreadModal
          post={threadPost}
          replies={threadReplies}
          currentUser={currentUser}
          privateKey={privateKey}
          likedPostIds={likedSet}
          bookmarkedPostIds={bookmarkedSet}
          feedContext={postFeedContext}
          actions={postFeedActions}
          onClose={() => setThreadPost(null)}
          onSubmitReply={async ({ content, mediaFile, encryptPost, linkMetadata }) => {
            await createPost({
              author: currentUser,
              content,
              mediaFile,
              encryptPost,
              linkMetadata,
              privateKey,
              parentPost: threadPost,
              allUsers,
              onPushNotify: sendPushViaWs,
            });
          }}
        />
      )}

      {showUnlockPrompt && (
        <UnlockVaultModal
          passphrase={unlockPin}
          error={unlockError}
          onPassphraseChange={setUnlockPin}
          onSubmit={handleUnlockSubmit}
          onClose={() => setShowUnlockPrompt(false)}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <KestrelApp />
    </ErrorBoundary>
  );
}
