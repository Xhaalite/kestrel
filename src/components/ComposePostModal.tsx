import type { ComponentProps } from 'react';
import { X } from 'lucide-react';
import { PostComposer } from './PostComposer';
import type { PostItem, UserProfile } from '../types';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';

type PostSubmitHandler = ComponentProps<typeof PostComposer>['onSubmit'];

interface ComposePostModalProps {
  currentUser: UserProfile;
  privateKey: IdentityPrivateKey | null;
  replyTarget: PostItem | null;
  repostTarget: PostItem | null;
  onCancel: () => void;
  onSubmit: PostSubmitHandler;
}

export function ComposePostModal({
  currentUser,
  privateKey,
  replyTarget,
  repostTarget,
  onCancel,
  onSubmit,
}: ComposePostModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-start sm:items-center justify-center p-4 pt-12">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="font-display text-sm font-bold">
            {replyTarget ? 'Reply' : repostTarget ? 'Repost with comment' : 'New Post'}
          </span>
          <button
            type="button"
            onClick={onCancel}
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
          onCancelContext={onCancel}
          onSubmit={onSubmit}
        />
      </div>
    </div>
  );
}
