import { PostCard, type PostCardProps } from './PostCard';
import type { PostItem, UserProfile } from '../types';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';

export type PostFeedActions = Omit<
  PostCardProps,
  'post' | 'currentUser' | 'authorProfile' | 'privateKey' | 'liked' | 'bookmarked' | 'repostedPost'
>;

interface PostFeedProps extends PostFeedActions {
  posts: PostItem[];
  currentUser: UserProfile;
  allUsersByUid: Map<string, UserProfile>;
  postsById: Map<string, PostItem>;
  privateKey: IdentityPrivateKey | null;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
}

export function PostFeed({
  posts,
  currentUser,
  allUsersByUid,
  postsById,
  privateKey,
  likedPostIds,
  bookmarkedPostIds,
  ...actions
}: PostFeedProps) {
  return posts.map((post) => (
    <PostCard
      key={post.id}
      post={post}
      currentUser={currentUser}
      authorProfile={allUsersByUid.get(post.authorUid)}
      privateKey={privateKey}
      liked={likedPostIds.has(post.id)}
      bookmarked={bookmarkedPostIds.has(post.id)}
      repostedPost={post.repostOfId ? (postsById.get(post.repostOfId) ?? null) : null}
      {...actions}
    />
  ));
}
