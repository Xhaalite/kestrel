import type { ComponentProps } from 'react';
import { X } from 'lucide-react';
import { PostCard } from './PostCard';
import { PostComposer } from './PostComposer';
import { PostFeed, type PostFeedActions } from './PostFeed';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';
import type { PostItem, UserProfile } from '../types';

type PostSubmitHandler = ComponentProps<typeof PostComposer>['onSubmit'];
type PostFeedContext = Pick<ComponentProps<typeof PostFeed>, 'allUsersByUid' | 'postsById'>;

interface PostThreadModalProps {
  post: PostItem;
  replies: PostItem[];
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  likedPostIds: Set<string>;
  bookmarkedPostIds: Set<string>;
  feedContext: PostFeedContext;
  actions: PostFeedActions;
  onClose: () => void;
  onSubmitReply: PostSubmitHandler;
}

export function PostThreadModal({
  post,
  replies,
  currentUser,
  privateKey,
  likedPostIds,
  bookmarkedPostIds,
  feedContext,
  actions,
  onClose,
  onSubmitReply,
}: PostThreadModalProps) {
  const threadActions: PostFeedActions = {
    ...actions,
    onSelectHashtag: (tag) => {
      onClose();
      actions.onSelectHashtag(tag);
    },
    onSelectUser: (uidOrHandle) => {
      onClose();
      actions.onSelectUser(uidOrHandle);
    },
    onReply: (replyPost) => {
      onClose();
      actions.onReply(replyPost);
    },
    onRepost: (repostPost) => {
      onClose();
      actions.onRepost(repostPost);
    },
    onDeletePost: async (targetPost) => {
      await actions.onDeletePost(targetPost);
      if (targetPost.id === post.id) onClose();
    },
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="font-display text-sm font-bold">Post Thread</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="overflow-y-auto flex-1">
          <PostCard
            post={post}
            currentUser={currentUser}
            authorProfile={feedContext.allUsersByUid.get(post.authorUid)}
            privateKey={privateKey}
            liked={likedPostIds.has(post.id)}
            bookmarked={bookmarkedPostIds.has(post.id)}
            repostedPost={
              post.repostOfId ? (feedContext.postsById.get(post.repostOfId) ?? null) : null
            }
            onSelectHashtag={threadActions.onSelectHashtag}
            onSelectUser={threadActions.onSelectUser}
            onToggleLike={threadActions.onToggleLike}
            onToggleBookmark={threadActions.onToggleBookmark}
            onReply={threadActions.onReply}
            onRepost={threadActions.onRepost}
            onUpdatePost={threadActions.onUpdatePost}
            onDeletePost={threadActions.onDeletePost}
            onOpenQuotedPost={threadActions.onOpenQuotedPost}
          />
          <PostComposer
            currentUser={currentUser}
            vaultUnlocked={Boolean(privateKey)}
            replyTo={post}
            placeholder={`Reply to @${post.authorHandle}...`}
            onSubmit={onSubmitReply}
          />
          <PostFeed
            posts={replies}
            currentUser={currentUser}
            privateKey={privateKey}
            likedPostIds={likedPostIds}
            bookmarkedPostIds={bookmarkedPostIds}
            {...feedContext}
            {...threadActions}
          />
        </div>
      </div>
    </div>
  );
}
