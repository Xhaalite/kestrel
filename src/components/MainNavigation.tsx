import type { ReactNode } from 'react';
import {
  Bookmark,
  Bell,
  Compass,
  Feather,
  Home,
  LogOut,
  Mail,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import type { ActiveTab, ThemeMode, UserProfile } from '../types';

interface NavigationItem {
  id: ActiveTab;
  label: string;
  icon: ReactNode;
  badge?: number;
}

interface MainNavigationProps {
  currentUser: UserProfile;
  activeTab: ActiveTab;
  theme: ThemeMode;
  unreadNotifCount: number;
  unreadDmNotifCount: number;
  onToggleTheme: () => void;
  onSelectTab: (tab: ActiveTab) => void;
  onSelectOwnProfile: () => void;
  onCompose: () => void;
  onSignOut: () => void;
}

export function MainNavigation({
  currentUser,
  activeTab,
  theme,
  unreadNotifCount,
  unreadDmNotifCount,
  onToggleTheme,
  onSelectTab,
  onSelectOwnProfile,
  onCompose,
  onSignOut,
}: MainNavigationProps) {
  const navItems: NavigationItem[] = [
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

  const handleSelectTab = (tab: ActiveTab) => {
    if (tab === 'profile') onSelectOwnProfile();
    onSelectTab(tab);
  };

  return (
    <>
      <header className="md:hidden sticky top-0 z-30 h-[52px] px-4 bg-white/90 dark:bg-[#090D16]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onSelectOwnProfile}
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
            : navItems.find((item) => item.id === activeTab)?.label || 'Kestrel'}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onSelectTab('sovereignty')}
            aria-label="Data Sovereignty Vault"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"
          >
            <ShieldCheck className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle theme"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <aside className="hidden md:flex flex-col justify-between w-[240px] xl:w-[260px] shrink-0 sticky top-0 h-screen px-4 py-5">
        <div>
          <div className="px-3 flex items-center justify-between">
            <button
              type="button"
              onClick={() => onSelectTab('home')}
              className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100"
            >
              Kestrel
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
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
                  onClick={() => handleSelectTab(item.id)}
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
            onClick={onCompose}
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
              onClick={onSignOut}
              title="Sign out"
              className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {activeTab !== 'messages' && (
        <button
          type="button"
          onClick={onCompose}
          aria-label="Compose post"
          className="md:hidden fixed right-4 bottom-[74px] z-30 w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-700 text-white shadow-lg flex items-center justify-center"
        >
          <Feather className="w-5 h-5" />
        </button>
      )}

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
              onClick={() => onSelectTab(tab.id)}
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
    </>
  );
}
