import type { ComponentProps } from 'react';
import { PostComposer } from './PostComposer';
import { PostFeed, type PostFeedActions } from './PostFeed';
import type { PostItem, UserProfile } from '../types';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';

type FeedFilter = 'all' | 'following' | 'media' | 'encrypted';
type PostSubmitHandler = ComponentProps<typeof PostComposer>['onSubmit'];
type FeedContext = Pick<ComponentProps<typeof PostFeed>, 'allUsersByUid' | 'postsById'>;

interface HomeTimelineProps {
  posts: PostItem[];
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  feedFilter: FeedFilter;
  onFeedFilterChange: (filter: FeedFilter) => void;
  onSubmitPost: PostSubmitHandler;
  feedContext: FeedContext;
  feedActions: PostFeedActions;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
}

const filters: Array<[FeedFilter, string, string]> = [
  ['all', 'For You', 'For You'],
  ['following', 'Following', 'Following'],
  ['media', 'Media', 'Media'],
  ['encrypted', 'Private E2EE', 'Private'],
];

export function HomeTimeline({
  posts,
  currentUser,
  privateKey,
  feedFilter,
  onFeedFilterChange,
  onSubmitPost,
  feedContext,
  feedActions,
  likedPostIds,
  bookmarkedPostIds,
}: HomeTimelineProps) {
  return (
    <div>
      <div className="hidden md:flex items-center justify-between px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-20 bg-white/90 dark:bg-[#090D16]/90 backdrop-blur-md">
        <h1 className="font-display text-lg font-bold">Home</h1>
        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 text-xs font-medium">
          {filters.map(([key, desktopLabel]) => (
            <button
              key={key}
              type="button"
              onClick={() => onFeedFilterChange(key)}
              className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                feedFilter === key
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {desktopLabel}
            </button>
          ))}
        </div>
      </div>

      <div className="md:hidden flex border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
        {filters.map(([key, , mobileLabel]) => (
          <button
            key={key}
            type="button"
            onClick={() => onFeedFilterChange(key)}
            className={`flex-1 py-2.5 text-center ${
              feedFilter === key
                ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {mobileLabel}
          </button>
        ))}
      </div>

      <PostComposer
        currentUser={currentUser}
        vaultUnlocked={Boolean(privateKey)}
        onSubmit={onSubmitPost}
      />

      {posts.length === 0 ? (
        <div className="p-10 text-center">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            No posts in this feed yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Publish a post above or explore hashtags and registered members.
          </p>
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
