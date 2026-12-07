import React, { useState } from 'react';
import {
  Bell,
  Download,
  Eye,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  requestBrowserNotificationPermission,
  supportsBrowserNotifications,
} from '../lib/notifications';
import {
  exportSovereignDataArchive,
  purgeEntireAccount,
  rotateIdentityKeys,
  updateUserProfile,
  updateVaultPreferences,
} from '../lib/socialApi';
import type { IdentityPrivateKey } from '../lib/hybridCrypto';
import type { ThemeMode, UserProfile, UserVault } from '../types';

interface SovereigntyViewProps {
  profile: UserProfile;
  vault: UserVault;
  privateKey: IdentityPrivateKey | null;
  usersByUid: Map<string, UserProfile>;
  theme: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  onKeysRotated: (profile: UserProfile, vault: UserVault, newKey: IdentityPrivateKey) => void;
  onRequestUnlock: () => void;
  onLockLocalKey: () => Promise<void>;
}

export const SovereigntyView: React.FC<SovereigntyViewProps> = ({
  profile,
  vault,
  privateKey,
  usersByUid,
  theme,
  onChangeTheme,
  onKeysRotated,
  onRequestUnlock,
  onLockLocalKey,
}) => {
  const [exporting, setExporting] = useState(false);
  const [newPassphrase, setNewPassphrase] = useState('');
  const [rotating, setRotating] = useState(false);
  const [purgeText, setPurgeText] = useState('');
  const [purging, setPurging] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleTogglePush = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!vault.pushEnabled) {
      if (!supportsBrowserNotifications()) {
        setErrorMessage('Browser notifications are not supported on this device.');
        return;
      }
      const perm = await requestBrowserNotificationPermission();
      if (perm !== 'granted') {
        setErrorMessage('Notification permission was not granted by the browser.');
        return;
      }
      await updateVaultPreferences(profile.uid, { pushEnabled: true });
      setStatusMessage('Push notifications enabled for mentions and encrypted direct messages.');
    } else {
      await updateVaultPreferences(profile.uid, { pushEnabled: false });
      setStatusMessage('Push notifications paused across your synced devices.');
    }
  };

  const handleToggleDiscoverable = async () => {
    setErrorMessage(null);
    await updateUserProfile(profile.uid, {
      displayName: profile.displayName,
      handle: profile.handle,
      bio: profile.bio,
      avatarUrl: profile.avatarUrl,
      bannerUrl: profile.bannerUrl,
      isDiscoverable: !profile.isDiscoverable,
    });
    setStatusMessage(
      !profile.isDiscoverable
        ? 'Your profile is now discoverable in search and directories.'
        : 'Your profile is now unlisted from public discovery.',
    );
  };

  const handleExport = async () => {
    setExporting(true);
    setErrorMessage(null);
    try {
      const archive = await exportSovereignDataArchive({
        profile,
        vault,
        privateKey,
        usersByUid,
      });
      const blob = new Blob([JSON.stringify(archive, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kestrel-sovereign-export-${profile.handle}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatusMessage('Complete portable JSON archive downloaded.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleRotateKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    if (!privateKey) {
      onRequestUnlock();
      return;
    }
    if (newPassphrase.length < 8) {
      setErrorMessage('New Vault passphrase must be at least 8 characters.');
      return;
    }
    setRotating(true);
    try {
      const res = await rotateIdentityKeys(profile, privateKey, newPassphrase);
      onKeysRotated(res.profile, res.vault, res.privateKey);
      setNewPassphrase('');
      setStatusMessage(
        `Hybrid ML-KEM-768 + X25519 identity rotated. New fingerprint: ${res.profile.keyFingerprint}`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Key rotation failed.');
    } finally {
      setRotating(false);
    }
  };

  const handlePurge = async () => {
    if (purgeText !== 'DELETE MY ACCOUNT') return;
    setPurging(true);
    setErrorMessage(null);
    try {
      await purgeEntireAccount(profile.uid);
      window.location.replace('/');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Account purge encountered an error.');
      setPurging(false);
    }
  };

  return (
    <div className="divide-y divide-slate-200 dark:divide-slate-800">
      <div className="p-5">
        <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
          <ShieldCheck className="w-5 h-5" />
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
            Data Sovereignty & Cryptographic Vault
          </h2>
        </div>
        <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          You retain complete ownership of your keys, personal metadata, encrypted messages, and
          media files.
        </p>
        {statusMessage && (
          <p className="mt-3 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            {statusMessage}
          </p>
        )}
        {errorMessage && (
          <p className="mt-3 text-xs font-medium text-red-600 dark:text-red-400">{errorMessage}</p>
        )}
      </div>

      {/* Cryptographic Key Identity */}
      <section className="p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-500" />
              <span>ML-KEM-768 + X25519 Hybrid Identity</span>
            </h3>
            <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400 break-all">
              Fingerprint: {profile.keyFingerprint}
            </p>
          </div>
          {privateKey ? (
            <button
              type="button"
              onClick={() => void onLockLocalKey()}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock on This Device</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRequestUnlock}
              className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 flex items-center gap-1.5 shrink-0"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Unlock Vault</span>
            </button>
          )}
        </div>

        <form onSubmit={handleRotateKeys} className="flex flex-col sm:flex-row gap-2.5 pt-2">
          <input
            type="password"
            minLength={8}
            value={newPassphrase}
            onChange={(e) => setNewPassphrase(e.target.value)}
            placeholder="New passphrase (min 8 chars) to rotate keys"
            className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={rotating || newPassphrase.length < 8}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center justify-center gap-1.5 shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{rotating ? 'Rotating...' : 'Rotate Keypair'}</span>
          </button>
        </form>
      </section>

      {/* Cross-Platform Sync, Theme & Privacy Controls */}
      <section className="p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Cross-Platform Sync & Privacy
        </h3>

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              Appearance Theme (Synced)
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Synchronizes light or dark mode across mobile and desktop sessions.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 shrink-0">
            {(['light', 'dark', 'system'] as ThemeMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeTheme(mode)}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg capitalize transition-colors ${
                  theme === mode
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 pt-2">
          <div>
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-slate-500" />
              <span>Push Notifications</span>
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Receive desktop and mobile alerts for mentions and direct messages.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleTogglePush()}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
              vault.pushEnabled
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {vault.pushEnabled ? 'Enabled' : 'Enable Push'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 pt-2">
          <div>
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Eye className="w-4 h-4 text-slate-500" />
              <span>Directory Discoverability</span>
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Control whether other members can find your profile in Explore & search.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleDiscoverable()}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
              profile.isDiscoverable
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            }`}
          >
            {profile.isDiscoverable ? 'Discoverable' : 'Unlisted'}
          </button>
        </div>
      </section>

      {/* Data Portability */}
      <section className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Portable Data Export
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Download your profile, posts, bookmarks, and decrypted messages as standard JSON.
          </p>
        </div>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExport()}
          className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 shrink-0"
        >
          <Download className="w-4 h-4" />
          <span>{exporting ? 'Preparing Archive...' : 'Export JSON Archive'}</span>
        </button>
      </section>

      {/* Right to Erasure */}
      <section className="p-5 space-y-3 bg-red-50/40 dark:bg-red-950/10">
        <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
          <Trash2 className="w-4 h-4" />
          <h3 className="text-sm font-semibold">Permanent Account Erasure</h3>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Permanently delete your profile, private cryptographic vault, posts, bookmarks, follow
          links, notifications, and uploaded media blobs. Type{' '}
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
            DELETE MY ACCOUNT
          </span>{' '}
          to confirm.
        </p>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={purgeText}
            onChange={(e) => setPurgeText(e.target.value)}
            placeholder="DELETE MY ACCOUNT"
            className="flex-1 px-3 py-2 text-xs font-mono rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-600"
          />
          <button
            type="button"
            disabled={purging || purgeText !== 'DELETE MY ACCOUNT'}
            onClick={() => void handlePurge()}
            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-semibold shrink-0"
          >
            {purging ? 'Purging Data...' : 'Erase All Data'}
          </button>
        </div>
      </section>
    </div>
  );
};
