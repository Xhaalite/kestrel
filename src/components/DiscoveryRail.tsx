import { Lock, Search, Unlock } from 'lucide-react';
import type { UserProfile } from '../types';

interface DiscoveryRailProps {
  searchQuery: string;
  trendingHashtags: Array<[string, number]>;
  allUsers: UserProfile[];
  currentUser: UserProfile;
  followingSet: Set<string>;
  privateKeyUnlocked: boolean;
  onSearchChange: (query: string) => void;
  onSelectHashtag: (tag: string) => void;
  onSelectUser: (uid: string) => void;
  onToggleFollow: (user: UserProfile) => void;
  onManageVault: () => void;
  keyFingerprint: string;
}

export function DiscoveryRail({
  searchQuery,
  trendingHashtags,
  allUsers,
  currentUser,
  followingSet,
  privateKeyUnlocked,
  onSearchChange,
  onSelectHashtag,
  onSelectUser,
  onToggleFollow,
  onManageVault,
  keyFingerprint,
}: DiscoveryRailProps) {
  const otherUsers = allUsers.filter((user) => user.uid !== currentUser.uid);

  return (
    <aside className="hidden lg:block w-[320px] xl:w-[350px] shrink-0 sticky top-0 h-screen overflow-y-auto px-5 py-5 space-y-5">
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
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
                onClick={() => onSelectHashtag(tag)}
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
          {otherUsers.slice(0, 5).map((user) => (
            <div key={user.uid} className="flex items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => onSelectUser(user.uid)}
                className="flex items-center gap-2.5 min-w-0 text-left"
              >
                <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold">
                  {user.avatarUrl ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.displayName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    user.displayName.slice(0, 1).toUpperCase()
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {user.displayName}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate">@{user.handle}</p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onToggleFollow(user)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold shrink-0 ${
                  followingSet.has(user.uid)
                    ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                }`}
              >
                {followingSet.has(user.uid) ? 'Following' : 'Follow'}
              </button>
            </div>
          ))}
          {otherUsers.length === 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Invite teammates or sign in from another account to discover members.
            </p>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            {privateKeyUnlocked ? (
              <Unlock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            )}
            <span>{privateKeyUnlocked ? 'Vault Unlocked' : 'Vault Locked'}</span>
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">
            {keyFingerprint.slice(0, 19)}
          </p>
        </div>
        <button
          type="button"
          onClick={onManageVault}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        >
          {privateKeyUnlocked ? 'Manage' : 'Unlock'}
        </button>
      </div>
    </aside>
  );
}
