import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  Compass,
  Feather,
  Hash,
  Home,
  Lock,
  LogOut,
  Mail,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  Unlock,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AuthOnboarding } from './components/AuthOnboarding';
import { DirectMessagesView } from './components/DirectMessagesView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PostCard, formatRelativeTime } from './components/PostCard';
import { PostComposer } from './components/PostComposer';
import { ProfileView } from './components/ProfileView';
import { SovereigntyView } from './components/SovereigntyView';
import { clearLocalPrivateKey, loadLocalPrivateKey } from './lib/crypto';
import { isHybridIdentityPublicKey, isIdentityPrivateKey, type IdentityPrivateKey } from './lib/hybridCrypto';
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
  const [privateKey, setPrivateKey] = useState<IdentityPrivateKey | null>(null);
  const [showUnlockPrompt, setShowUnlockPrompt] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Theme state (synced to <html> class & user vault)
  const [theme, setTheme] = useState<ThemeMode>('light');

  // Navigation & Filters
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [feedFilter, setFeedFilter] = useState<'all' | 'following' | 'media' | 'encrypted'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<'all' | Exclude<MediaType, 'none'>>('all');
  const [activeHashtag, setActiveHashtag] = useState<string | null>(null);
  const [viewedProfileUid, setViewedProfileUid] = useState<string | null>(null);
  const [dmPeerUid, setDmPeerUid] = useState<string | null>(null);

  // Modals / Contexts
  const [composeModalOpen, setComposeModalOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<PostItem | null>(null);
  const [repostTarget, setRepostTarget] = useState<PostItem | null>(null);
  const [threadPost, setThreadPost] = useState<PostItem | null>(null);

  // Server state is refreshed periodically; the websocket handles presence and typing.
  const [publicPosts, setPublicPosts] = useState<PostItem[]>([]);
  const [privatePosts, setPrivatePosts] = useState<PostItem[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [followingSet, setFollowingSet] = useState<Set<string>>(new Set());
  const [bookmarkedSet, setBookmarkedSet] = useState<Set<string>>(new Set());
  const [likedSet, setLikedSet] = useState<Set<string>>(new Set());
  const [conversations, setConversations] = useState<ConversationThread[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  // Real-time WebSocket Presence, Typing, & Toast Push Alerts
  const wsRef = useRef<WebSocket | null>(null);
  const [onlineUids, setOnlineUids] = useState<Set<string>>(new Set());
  const [typingByConv, setTypingByConv] = useState<Record<string, boolean>>({});
  const [toastAlert, setToastAlert] = useState<{ title: string; body: string } | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const pushEnabledRef = useRef(false);
  pushEnabledRef.current = Boolean(vault?.pushEnabled);

  // Apply Tailwind dark class whenever theme changes
  useEffect(() => {
    const root = document.documentElement;
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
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

  // Restore the HttpOnly session cookie when the page loads.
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

  // Load normalized SQLite data through the authenticated API and refresh it for updates.
  useEffect(() => {
    if (!authReady || !accountUser) {
      if (!accountUser) {
        setCurrentUser(null);
        setVault(null);
        setPrivateKey(null);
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
        setPrivatePosts((state.posts || []).filter((post) => post.visibility === 'private' && post.authorUid === accountUser.uid));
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
        if (firstLoad) {
          const cachedKey = await loadLocalPrivateKey(accountUser.uid);
          if (active) setPrivateKey(isIdentityPrivateKey(cachedKey) ? cachedKey : null);
        }
        firstLoad = false;
        setAuthError(null);
      } catch (error) {
        if (active) setAuthError(error instanceof Error ? error.message : 'Unable to load account data.');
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

  // WebSocket real-time connection for presence, typing indicators, & push alerts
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
            setOnlineUids(new Set(msg.onlineUids.filter((x): x is string => typeof x === 'string')));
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
          // Ignore invalid messages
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

  // Auto-dismiss toast alert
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

  // Trending Hashtags computed live from public posts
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
      const result = await apiPost<{ user: AuthAccount }>('/api/auth/register', { email, password });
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
    setPrivateKey(res.privateKey);
    setNeedsRegistration(false);
  };

  const handleUnlockVault = async (passphrase: string) => {
    if (!vault || !currentUser) return;
    const key = await unlockVaultWithPassphrase(vault, currentUser.publicKeyJwk, passphrase);
    setPrivateKey(key);
    setShowUnlockPrompt(false);
    setUnlockPin('');
    setUnlockError(null);
  };

  const handleRekeyIdentity = async (oldPassphrase: string, newPassphrase: string) => {
    if (!vault || !currentUser) return;
    const oldIdentity = await unlockVaultWithPassphrase(vault, currentUser.publicKeyJwk, oldPassphrase);
    const result = await rotateIdentityKeys(currentUser, oldIdentity, newPassphrase);
    setCurrentUser(result.profile);
    setAllUsers((users) => users.map((user) => user.uid === result.profile.uid ? result.profile : user));
    setVault(result.vault);
    setPrivateKey(result.privateKey);
  };

  const handleSignOut = async () => {
    if (currentUser) await clearLocalPrivateKey(currentUser.uid);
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

  // Filtered feed for Home & Explore
  const homeFeedPosts = useMemo(() => {
    return allPosts.filter((p) => {
      if (p.parentPostId) return false;
      if (feedFilter === 'following') {
        return (
          !p.isEncrypted &&
          (followingSet.has(p.authorUid) || p.authorUid === currentUser?.uid)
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

  const viewedProfile =
    (viewedProfileUid && allUsersByUid.get(viewedProfileUid)) || currentUser;

  const navItems: { id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'home', label: 'Home', icon: <Home className="w-5 h-5" /> },
    { id: 'explore', label: 'Explore', icon: <Compass className="w-5 h-5" /> },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: <Bell className="w-5 h-5" />,
      badge: unreadNotifCount,
    },
    {
      id: 'messages',
      label: 'Messages',
      icon: <Mail className="w-5 h-5" />,
      badge: unreadDmNotifCount,
    },
    { id: 'bookmarks', label: 'Bookmarks', icon: <Bookmark className="w-5 h-5" /> },
    { id: 'profile', label: 'Profile', icon: <UserIcon className="w-5 h-5" /> },
    { id: 'sovereignty', label: 'Sovereignty', icon: <ShieldCheck className="w-5 h-5" /> },
  ];

  return (
    <div className="min-h-screen bg-white dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      {/* Real-time Push Toast */}
      {toastAlert && (
        <div className="fixed top-4 right-4 z-50 max-w-xs w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-lg flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {toastAlert.title}
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
              {toastAlert.body}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setToastAlert(null)}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Mobile Top Bar */}
      <header className="md:hidden sticky top-0 z-30 h-[52px] px-4 bg-white/90 dark:bg-[#090D16]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => {
            setViewedProfileUid(currentUser.uid);
            setActiveTab('profile');
          }}
          className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold"
        >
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
        </button>

        <span className="font-display text-base font-bold tracking-tight truncate">
          {activeTab === 'home'
            ? 'Kestrel'
            : navItems.find((n) => n.id === activeTab)?.label || 'Kestrel'}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('sovereignty')}
            aria-label="Data Sovereignty Vault"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"
          >
            <ShieldCheck className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleToggleTheme}
            aria-label="Toggle theme"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <div className="max-w-7xl mx-auto flex justify-center">
        {/* Left Navigation Sidebar */}
        <aside className="hidden md:flex flex-col justify-between w-[240px] xl:w-[260px] shrink-0 sticky top-0 h-screen px-4 py-5">
          <div>
            <div className="px-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActiveTab('home')}
                className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100"
              >
                Kestrel
              </button>
              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label="Toggle dark mode"
                className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>

            <nav className="mt-6 space-y-1">
              {navItems.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'profile') setViewedProfileUid(currentUser.uid);
                      setActiveTab(item.id);
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between text-sm transition-colors whitespace-nowrap ${
                      isActive
                        ? 'font-semibold text-blue-600 dark:text-blue-400 bg-blue-50/80 dark:bg-blue-950/40'
                        : 'font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {item.badge !== undefined && item.badge > 0 && (
                      <span className="font-mono text-xs tabular-nums text-blue-600 dark:text-blue-400 font-semibold">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              onClick={() => {
                setReplyTarget(null);
                setRepostTarget(null);
                setComposeModalOpen(true);
              }}
              className="mt-6 w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <Feather className="w-4 h-4" />
              <span>Compose Post</span>
            </button>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="px-2 flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold">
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
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {currentUser.displayName}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  @{currentUser.handle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title="Sign out"
                className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Center Stream Column */}
        <main className="w-full max-w-[640px] min-h-screen pb-20 md:pb-8 md:border-x border-slate-200 dark:border-slate-800">
          {!privateKey && (
            <div className="px-4 py-2.5 bg-blue-50/80 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-900/50 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-blue-900 dark:text-blue-200">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Your E2EE Vault is locked on this device. Unlock to read encrypted DMs and private posts.</span>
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

          {/* HOME TIMELINE */}
          {activeTab === 'home' && (
            <div>
              <div className="hidden md:flex items-center justify-between px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-20 bg-white/90 dark:bg-[#090D16]/90 backdrop-blur-md">
                <h1 className="font-display text-lg font-bold">Home</h1>
                <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 text-xs font-medium">
                  {(
                    [
                      ['all', 'For You'],
                      ['following', 'Following'],
                      ['media', 'Media'],
                      ['encrypted', 'Private E2EE'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFeedFilter(key)}
                      className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                        feedFilter === key
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="md:hidden flex border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
                {(
                  [
                    ['all', 'For You'],
                    ['following', 'Following'],
                    ['media', 'Media'],
                    ['encrypted', 'Private'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFeedFilter(key)}
                    className={`flex-1 py-2.5 text-center ${
                      feedFilter === key
                        ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <PostComposer
                currentUser={currentUser}
                vaultUnlocked={Boolean(privateKey)}
                onSubmit={async ({ content, mediaFile, encryptPost, linkMetadata }) => {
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
              />

              {homeFeedPosts.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    No posts in this feed yet
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Publish a post above or explore hashtags and registered members.
                  </p>
                </div>
              ) : (
                homeFeedPosts.map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    currentUser={currentUser}
                    authorProfile={allUsersByUid.get(post.authorUid)}
                    privateKey={privateKey}
                    liked={likedSet.has(post.id)}
                    bookmarked={bookmarkedSet.has(post.id)}
                    repostedPost={post.repostOfId ? postsById.get(post.repostOfId) || null : null}
                    onSelectHashtag={handleSelectHashtag}
                    onSelectUser={handleSelectUser}
                    onToggleLike={handleToggleLike}
                    onToggleBookmark={handleToggleBookmark}
                    onReply={(p) => {
                      setReplyTarget(p);
                      setRepostTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onRepost={(p) => {
                      setRepostTarget(p);
                      setReplyTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onUpdatePost={async (p, txt) => {
                      await updatePostContent(p, txt, currentUser, privateKey);
                    }}
                    onDeletePost={async (p) => {
                      await deletePostItem(p, currentUser);
                    }}
                    onOpenThread={(p) => setThreadPost(p)}
                    onOpenQuotedPost={handleOpenQuotedPost}
                  />
                ))
              )}
            </div>
          )}

          {/* EXPLORE / SEARCH / HASHTAGS */}
          {activeTab === 'explore' && (
            <div>
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search posts, #hashtags, or @users..."
                    className="w-full pl-10 pr-9 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 text-xs font-medium">
                    {(['all', 'image', 'audio', 'video'] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setMediaFilter(type)}
                        className={`px-2.5 py-1 rounded-lg capitalize transition-colors ${
                          mediaFilter === type
                            ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {type}
                      </button>
                    ))}
                  </div>

                  {activeHashtag && (
                    <button
                      type="button"
                      onClick={() => setActiveHashtag(null)}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 flex items-center gap-1 hover:underline"
                    >
                      <span>Filtering #{activeHashtag}</span>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {trendingHashtags.length > 0 && !searchQuery && !activeHashtag && (
                <div className="p-4 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                    Trending Hashtags
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    {trendingHashtags.map(([tag, count]) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setActiveHashtag(tag)}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 text-left hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors"
                      >
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1">
                          <Hash className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                          <span className="truncate">{tag}</span>
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {count} {count === 1 ? 'post' : 'posts'}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {exploreUsers.length > 0 && (
                <div className="border-b border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="px-4 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    People
                  </div>
                  {exploreUsers.map((u) => (
                    <div
                      key={u.uid}
                      className="px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectUser(u.uid)}
                        className="flex items-center gap-3 min-w-0 text-left"
                      >
                        <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center font-semibold">
                          {u.avatarUrl ? (
                            <img
                              src={u.avatarUrl}
                              alt={u.displayName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            u.displayName.slice(0, 1).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {u.displayName}
                          </p>
                          <p className="text-xs text-slate-500 truncate">@{u.handle}</p>
                        </div>
                      </button>
                      {u.uid !== currentUser.uid && (
                        <button
                          type="button"
                          onClick={() => void handleToggleFollow(u)}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold shrink-0 ${
                            followingSet.has(u.uid)
                              ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                              : 'bg-blue-600 text-white hover:bg-blue-700'
                          }`}
                        >
                          {followingSet.has(u.uid) ? 'Following' : 'Follow'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {explorePosts.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  No posts match your search or filter criteria.
                </div>
              ) : (
                explorePosts.map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    currentUser={currentUser}
                    authorProfile={allUsersByUid.get(post.authorUid)}
                    privateKey={privateKey}
                    liked={likedSet.has(post.id)}
                    bookmarked={bookmarkedSet.has(post.id)}
                    repostedPost={post.repostOfId ? postsById.get(post.repostOfId) || null : null}
                    onSelectHashtag={handleSelectHashtag}
                    onSelectUser={handleSelectUser}
                    onToggleLike={handleToggleLike}
                    onToggleBookmark={handleToggleBookmark}
                    onReply={(p) => {
                      setReplyTarget(p);
                      setRepostTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onRepost={(p) => {
                      setRepostTarget(p);
                      setReplyTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onUpdatePost={async (p, txt) => {
                      await updatePostContent(p, txt, currentUser, privateKey);
                    }}
                    onDeletePost={async (p) => {
                      await deletePostItem(p, currentUser);
                    }}
                    onOpenThread={(p) => setThreadPost(p)}
                    onOpenQuotedPost={handleOpenQuotedPost}
                  />
                ))
              )}
            </div>
          )}

          {/* NOTIFICATIONS */}
          {activeTab === 'notifications' && (
            <div>
              <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h1 className="font-display text-lg font-bold">Notifications</h1>
                {unreadNotifCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void markAllNotificationsRead(notifications)}
                    className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Mark all read
                  </button>
                )}
              </div>

              {notifications.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  No notifications yet. Mentions, replies, follows, likes, and DMs appear here in real time.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {notifications.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        if (!n.read) void markNotificationRead(n.id);
                        if (n.type === 'dm') {
                          setDmPeerUid(n.actorUid);
                          setActiveTab('messages');
                        } else if (n.postId && postsById.has(n.postId)) {
                          setThreadPost(postsById.get(n.postId)!);
                        } else {
                          handleSelectUser(n.actorUid);
                        }
                      }}
                      className={`w-full px-4 py-3.5 text-left flex items-start gap-3 transition-colors ${
                        n.read
                          ? 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                          : 'bg-blue-50/50 dark:bg-blue-950/20 hover:bg-blue-50 dark:hover:bg-blue-950/30'
                      }`}
                    >
                      <div className="w-9 h-9 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold">
                        {n.actorAvatar ? (
                          <img
                            src={n.actorAvatar}
                            alt={n.actorName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          n.actorName.slice(0, 1).toUpperCase()
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-slate-900 dark:text-slate-100">
                          <span className="font-semibold">{n.actorName}</span>{' '}
                          <span className="text-slate-500">@{n.actorHandle}</span>{' '}
                          {n.type === 'mention' && 'mentioned you in a post'}
                          {n.type === 'reply' && 'replied to your post'}
                          {n.type === 'like' && 'liked your post'}
                          {n.type === 'repost' && 'reposted your post'}
                          {n.type === 'follow' && 'started following you'}
                          {n.type === 'dm' && 'sent you an encrypted direct message'}
                        </p>
                        {n.snippet && (
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
                            {n.snippet}
                          </p>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                        {formatRelativeTime(n.createdAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* DIRECT MESSAGES */}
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

          {/* BOOKMARKS */}
          {activeTab === 'bookmarks' && (
            <div>
              <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h1 className="font-display text-lg font-bold">Bookmarks</h1>
              </div>
              {bookmarkedPosts.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Bookmark posts to keep them saved privately in your account.
                </div>
              ) : (
                bookmarkedPosts.map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    currentUser={currentUser}
                    authorProfile={allUsersByUid.get(post.authorUid)}
                    privateKey={privateKey}
                    liked={likedSet.has(post.id)}
                    bookmarked={bookmarkedSet.has(post.id)}
                    repostedPost={post.repostOfId ? postsById.get(post.repostOfId) || null : null}
                    onSelectHashtag={handleSelectHashtag}
                    onSelectUser={handleSelectUser}
                    onToggleLike={handleToggleLike}
                    onToggleBookmark={handleToggleBookmark}
                    onReply={(p) => {
                      setReplyTarget(p);
                      setRepostTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onRepost={(p) => {
                      setRepostTarget(p);
                      setReplyTarget(null);
                      setComposeModalOpen(true);
                    }}
                    onUpdatePost={async (p, txt) => {
                      await updatePostContent(p, txt, currentUser, privateKey);
                    }}
                    onDeletePost={async (p) => {
                      await deletePostItem(p, currentUser);
                    }}
                    onOpenThread={(p) => setThreadPost(p)}
                    onOpenQuotedPost={handleOpenQuotedPost}
                  />
                ))
              )}
            </div>
          )}

          {/* PROFILE */}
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
              onReply={(p) => {
                setReplyTarget(p);
                setRepostTarget(null);
                setComposeModalOpen(true);
              }}
              onRepost={(p) => {
                setRepostTarget(p);
                setReplyTarget(null);
                setComposeModalOpen(true);
              }}
              onUpdatePost={async (p, txt) => {
                await updatePostContent(p, txt, currentUser, privateKey);
              }}
              onDeletePost={async (p) => {
                await deletePostItem(p, currentUser);
              }}
              onProfileUpdated={(profile) => {
                setCurrentUser(profile);
                setAllUsers((users) => users.map((user) => user.uid === profile.uid ? profile : user));
              }}
            />
          )}

          {/* DATA SOVEREIGNTY */}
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
                setAllUsers((users) => users.map((user) => user.uid === newProfile.uid ? newProfile : user));
                setVault(newVault);
                setPrivateKey(newKey);
              }}
              onRequestUnlock={() => setShowUnlockPrompt(true)}
              onLockLocalKey={async () => {
                await clearLocalPrivateKey(currentUser.uid);
                setPrivateKey(null);
              }}
            />
          )}
        </main>

        {/* Right Discovery & Trends Rail */}
        <aside className="hidden lg:block w-[320px] xl:w-[350px] shrink-0 sticky top-0 h-screen overflow-y-auto px-5 py-5 space-y-5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (activeTab !== 'explore' && e.target.value.trim()) {
                  setActiveTab('explore');
                }
              }}
              placeholder="Search Kestrel..."
              className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 bg-slate-50/50 dark:bg-slate-900/40">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              Trending Hashtags
            </h2>
            {trendingHashtags.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Include #hashtags in posts to populate live trends.
              </p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {trendingHashtags.map(([tag, count]) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleSelectHashtag(tag)}
                    className="w-full flex items-center justify-between text-left group"
                  >
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-200 group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                      #{tag}
                    </span>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {count}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 bg-slate-50/50 dark:bg-slate-900/40">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              Registered Members
            </h2>
            <div className="mt-3 space-y-3">
              {allUsers
                .filter((u) => u.uid !== currentUser.uid)
                .slice(0, 5)
                .map((u) => (
                  <div key={u.uid} className="flex items-center justify-between gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleSelectUser(u.uid)}
                      className="flex items-center gap-2.5 min-w-0 text-left"
                    >
                      <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold">
                        {u.avatarUrl ? (
                          <img
                            src={u.avatarUrl}
                            alt={u.displayName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          u.displayName.slice(0, 1).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {u.displayName}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">@{u.handle}</p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleFollow(u)}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold shrink-0 ${
                        followingSet.has(u.uid)
                          ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      }`}
                    >
                      {followingSet.has(u.uid) ? 'Following' : 'Follow'}
                    </button>
                  </div>
                ))}
              {allUsers.filter((u) => u.uid !== currentUser.uid).length === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Invite teammates or sign in from another account to discover members.
                </p>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                {privateKey ? (
                  <Unlock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                )}
                <span>{privateKey ? 'Vault Unlocked' : 'Vault Locked'}</span>
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">
                {currentUser.keyFingerprint.slice(0, 19)}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                privateKey ? setActiveTab('sovereignty') : setShowUnlockPrompt(true)
              }
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              {privateKey ? 'Manage' : 'Unlock'}
            </button>
          </div>
        </aside>
      </div>

      {/* Mobile Floating Compose Button */}
      {activeTab !== 'messages' && (
        <button
          type="button"
          onClick={() => {
            setReplyTarget(null);
            setRepostTarget(null);
            setComposeModalOpen(true);
          }}
          aria-label="Compose post"
          className="md:hidden fixed right-4 bottom-[74px] z-30 w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-700 text-white shadow-lg flex items-center justify-center"
        >
          <Feather className="w-5 h-5" />
        </button>
      )}

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 pb-safe bg-white/95 dark:bg-[#090D16]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center">
        {(
          [
            { id: 'home', label: 'Home', icon: <Home className="w-5 h-5" /> },
            { id: 'explore', label: 'Explore', icon: <Search className="w-5 h-5" /> },
            {
              id: 'notifications',
              label: 'Alerts',
              icon: <Bell className="w-5 h-5" />,
              badge: unreadNotifCount,
            },
            {
              id: 'messages',
              label: 'Messages',
              icon: <Mail className="w-5 h-5" />,
              badge: unreadDmNotifCount,
            },
            { id: 'bookmarks', label: 'Saved', icon: <Bookmark className="w-5 h-5" /> },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`h-full flex flex-col items-center justify-center relative ${
                active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {tab.icon}
              <span className="text-[10px] font-medium mt-0.5">{tab.label}</span>
              {'badge' in tab && tab.badge !== undefined && tab.badge > 0 && (
                <span className="absolute top-1.5 right-4 font-mono text-[10px] font-bold text-blue-600 dark:text-blue-400">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Compose / Reply / Repost Modal */}
      {composeModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-start sm:items-center justify-center p-4 pt-12">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="font-display text-sm font-bold">
                {replyTarget ? 'Reply' : repostTarget ? 'Repost with comment' : 'New Post'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setComposeModalOpen(false);
                  setReplyTarget(null);
                  setRepostTarget(null);
                }}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <PostComposer
              currentUser={currentUser}
              vaultUnlocked={Boolean(privateKey)}
              replyTo={replyTarget}
              repostOf={repostTarget}
              onCancelContext={() => {
                setComposeModalOpen(false);
                setReplyTarget(null);
                setRepostTarget(null);
              }}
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
          </div>
        </div>
      )}

      {/* Post Thread Modal */}
      {threadPost && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="font-display text-sm font-bold">Post Thread</span>
              <button
                type="button"
                onClick={() => setThreadPost(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto flex-1">
              <PostCard
                post={threadPost}
                currentUser={currentUser}
                authorProfile={allUsersByUid.get(threadPost.authorUid)}
                privateKey={privateKey}
                liked={likedSet.has(threadPost.id)}
                bookmarked={bookmarkedSet.has(threadPost.id)}
                repostedPost={threadPost.repostOfId ? postsById.get(threadPost.repostOfId) || null : null}
                onSelectHashtag={(t) => {
                  setThreadPost(null);
                  handleSelectHashtag(t);
                }}
                onSelectUser={(u) => {
                  setThreadPost(null);
                  handleSelectUser(u);
                }}
                onToggleLike={handleToggleLike}
                onToggleBookmark={handleToggleBookmark}
                onReply={(p) => {
                  setThreadPost(null);
                  setReplyTarget(p);
                  setRepostTarget(null);
                  setComposeModalOpen(true);
                }}
                onRepost={(p) => {
                  setThreadPost(null);
                  setRepostTarget(p);
                  setReplyTarget(null);
                  setComposeModalOpen(true);
                }}
                onUpdatePost={async (p, txt) => {
                  await updatePostContent(p, txt, currentUser, privateKey);
                }}
                onDeletePost={async (p) => {
                  await deletePostItem(p, currentUser);
                  setThreadPost(null);
                }}
                onOpenQuotedPost={handleOpenQuotedPost}
              />
              <PostComposer
                currentUser={currentUser}
                vaultUnlocked={Boolean(privateKey)}
                replyTo={threadPost}
                placeholder={`Reply to @${threadPost.authorHandle}...`}
                onSubmit={async ({ content, mediaFile, encryptPost, linkMetadata }) => {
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
              {threadReplies.map((r) => (
                <PostCard
                  key={r.id}
                  post={r}
                  currentUser={currentUser}
                  authorProfile={allUsersByUid.get(r.authorUid)}
                  privateKey={privateKey}
                  liked={likedSet.has(r.id)}
                  bookmarked={bookmarkedSet.has(r.id)}
                  repostedPost={r.repostOfId ? postsById.get(r.repostOfId) || null : null}
                  onSelectHashtag={(t) => {
                    setThreadPost(null);
                    handleSelectHashtag(t);
                  }}
                  onSelectUser={(u) => {
                    setThreadPost(null);
                    handleSelectUser(u);
                  }}
                  onToggleLike={handleToggleLike}
                  onToggleBookmark={handleToggleBookmark}
                  onReply={(p) => {
                    setThreadPost(null);
                    setReplyTarget(p);
                    setRepostTarget(null);
                    setComposeModalOpen(true);
                  }}
                  onRepost={(p) => {
                    setThreadPost(null);
                    setRepostTarget(p);
                    setReplyTarget(null);
                    setComposeModalOpen(true);
                  }}
                  onUpdatePost={async (p, txt) => {
                    await updatePostContent(p, txt, currentUser, privateKey);
                  }}
                  onDeletePost={async (p) => {
                    await deletePostItem(p, currentUser);
                  }}
                  onOpenQuotedPost={handleOpenQuotedPost} // Handle opening quoted posts in the thread view
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Vault Unlock Modal */}
      {showUnlockPrompt && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setUnlockError(null);
              try {
                await handleUnlockVault(unlockPin);
              } catch {
                setUnlockError('Incorrect Vault passphrase.');
              }
            }}
            className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold">Unlock E2EE Vault</h2>
              <button
                type="button"
                onClick={() => setShowUnlockPrompt(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Enter your Vault Passphrase to decrypt private messages and encrypted notes on this device.
            </p>
            <input
              type="password"
              required
              autoFocus
              value={unlockPin}
              onChange={(e) => setUnlockPin(e.target.value)}
              placeholder="Vault passphrase"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            {unlockError && <p className="text-xs text-red-600">{unlockError}</p>}
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
            >
              Unlock Private Keys
            </button>
          </form>
        </div>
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