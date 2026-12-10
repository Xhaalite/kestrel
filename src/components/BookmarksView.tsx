import { PostFeed, type PostFeedActions } from './PostFeed';
import type { PostItem, UserProfile } from '../types';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';

interface BookmarksViewProps {
  posts: PostItem[];
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
  allUsersByUid: Map<string, UserProfile>;
  postsById: Map<string, PostItem>;
  actions: PostFeedActions;
}

export function BookmarksView({
  posts,
  currentUser,
  privateKey,
  likedPostIds,
  bookmarkedPostIds,
  allUsersByUid,
  postsById,
  actions,
}: BookmarksViewProps) {
  return (
    <div>
      <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
        <h1 className="font-display text-lg font-bold">Bookmarks</h1>
      </div>
      {posts.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          Bookmark posts to keep them saved privately in your account.
        </div>
      ) : (
        <PostFeed
          posts={posts}
          currentUser={currentUser}
          privateKey={privateKey}
          likedPostIds={likedPostIds}
          bookmarkedPostIds={bookmarkedPostIds}
          allUsersByUid={allUsersByUid}
          postsById={postsById}
          {...actions}
        />
      )}
    </div>
  );
}
