import { X } from 'lucide-react';

interface NotificationToastProps {
  title: string;
  body: string;
  onClose: () => void;
}

export function NotificationToast({ title, body, onClose }: NotificationToastProps) {
  return (
    <div className="fixed top-4 right-4 z-50 max-w-xs w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-lg flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{title}</p>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">{body}</p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss notification"
        className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
