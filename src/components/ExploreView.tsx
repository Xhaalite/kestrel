import type { ComponentProps } from 'react';
import { Hash, Search, X } from 'lucide-react';
import { PostFeed, type PostFeedActions } from './PostFeed';
import type { MediaType, PostItem, UserProfile } from '../types';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';

type PostFeedContext = Pick<ComponentProps<typeof PostFeed>, 'allUsersByUid' | 'postsById'>;

interface ExploreViewProps {
  posts: PostItem[];
  users: UserProfile[];
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  searchQuery: string;
  mediaFilter: 'all' | Exclude<MediaType, 'none'>;
  activeHashtag: string | null;
  trendingHashtags: Array<[string, number]>;
  followingSet: Set<string>;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
  feedContext: PostFeedContext;
  feedActions: PostFeedActions;
  onSearchChange: (query: string) => void;
  onMediaFilterChange: (filter: 'all' | Exclude<MediaType, 'none'>) => void;
  onClearHashtag: () => void;
  onSelectHashtag: (tag: string) => void;
  onSelectUser: (uid: string) => void;
  onToggleFollow: (user: UserProfile) => void;
}

export function ExploreView({
  posts,
  users,
  currentUser,
  privateKey,
  searchQuery,
  mediaFilter,
  activeHashtag,
  trendingHashtags,
  followingSet,
  likedPostIds,
  bookmarkedPostIds,
  feedContext,
  feedActions,
  onSearchChange,
  onMediaFilterChange,
  onClearHashtag,
  onSelectHashtag,
  onSelectUser,
  onToggleFollow,
}: ExploreViewProps) {
  return (
    <div>
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search posts, #hashtags, or @users..."
            className="w-full pl-10 pr-9 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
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
                onClick={() => onMediaFilterChange(type)}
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
              onClick={onClearHashtag}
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
                onClick={() => onSelectHashtag(tag)}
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

      {users.length > 0 && (
        <div className="border-b border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          <div className="px-4 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            People
          </div>
          {users.map((user) => (
            <div key={user.uid} className="px-4 py-3 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onSelectUser(user.uid)}
                className="flex items-center gap-3 min-w-0 text-left"
              >
                <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center font-semibold">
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
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {user.displayName}
                  </p>
                  <p className="text-xs text-slate-500 truncate">@{user.handle}</p>
                </div>
              </button>
              {user.uid !== currentUser.uid && (
                <button
                  type="button"
                  onClick={() => onToggleFollow(user)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold shrink-0 ${
                    followingSet.has(user.uid)
                      ? 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                >
                  {followingSet.has(user.uid) ? 'Following' : 'Follow'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {posts.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No posts match your search or filter criteria.
        </div>
      ) : (
        <PostFeed
          posts={posts}
          currentUser={currentUser}
          privateKey={privateKey}
          likedPostIds={likedPostIds}
          bookmarkedPostIds={bookmarkedPostIds}
          {...feedContext}
          {...feedActions}
        />
      )}
    </div>
  );
}
