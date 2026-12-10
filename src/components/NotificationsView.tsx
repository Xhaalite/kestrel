import { formatRelativeTime } from './PostCard';
import type { AppNotification } from '../types';

interface NotificationsViewProps {
  notifications: AppNotification[];
  unreadCount: number;
  onMarkAllRead: () => void;
  onOpenNotification: (notification: AppNotification) => void;
}

export function NotificationsView({
  notifications,
  unreadCount,
  onMarkAllRead,
  onOpenNotification,
}: NotificationsViewProps) {
  return (
    <div>
      <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <h1 className="font-display text-lg font-bold">Notifications</h1>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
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
          {notifications.map((notification) => (
            <button
              key={notification.id}
              type="button"
              onClick={() => onOpenNotification(notification)}
              className={`w-full px-4 py-3.5 text-left flex items-start gap-3 transition-colors ${
                notification.read
                  ? 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                  : 'bg-blue-50/50 dark:bg-blue-950/20 hover:bg-blue-50 dark:hover:bg-blue-950/30'
              }`}
            >
              <div className="w-9 h-9 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0 flex items-center justify-center text-xs font-bold">
                {notification.actorAvatar ? (
                  <img
                    src={notification.actorAvatar}
                    alt={notification.actorName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  notification.actorName.slice(0, 1).toUpperCase()
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-slate-900 dark:text-slate-100">
                  <span className="font-semibold">{notification.actorName}</span>{' '}
                  <span className="text-slate-500">@{notification.actorHandle}</span>{' '}
                  {notification.type === 'mention' && 'mentioned you in a post'}
                  {notification.type === 'reply' && 'replied to your post'}
                  {notification.type === 'like' && 'liked your post'}
                  {notification.type === 'repost' && 'reposted your post'}
                  {notification.type === 'follow' && 'started following you'}
                  {notification.type === 'dm' && 'sent you an encrypted direct message'}
                </p>
                {notification.snippet && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
                    {notification.snippet}
                  </p>
                )}
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                {formatRelativeTime(notification.createdAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
