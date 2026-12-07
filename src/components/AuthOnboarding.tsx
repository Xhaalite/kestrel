import React, { useEffect, useState } from 'react';
import { ArrowRight, Lock, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { ThemeMode, UserVault } from '../types';
import { sanitizeHandle } from '../lib/socialApi';

export interface AuthAccount {
  uid: string;
  email: string;
}

interface AuthOnboardingProps {
  accountUser: AuthAccount | null;
  needsRegistration: boolean;
  requiresKeyRekey: boolean;
  vault: UserVault | null;
  authError: string | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLogin: (email: string, password: string) => Promise<void>;
  onRegister: (email: string, password: string) => Promise<void>;
  onCompleteRegistration: (params: {
    displayName: string;
    handle: string;
    passphrase: string;
  }) => Promise<void>;
  onUnlockVault: (passphrase: string) => Promise<void>;
  onRekeyIdentity: (oldPassphrase: string, newPassphrase: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export const AuthOnboarding: React.FC<AuthOnboardingProps> = ({
  accountUser,
  needsRegistration,
  requiresKeyRekey,
  vault,
  authError,
  theme,
  onToggleTheme,
  onLogin,
  onRegister,
  onCompleteRegistration,
  onUnlockVault,
  onRekeyIdentity,
  onSignOut,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState(accountUser?.email.split('@')[0] || '');
  const [handle, setHandle] = useState(
    accountUser ? sanitizeHandle(accountUser.email.split('@')[0], accountUser.uid) : '',
  );
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [oldVaultPassphrase, setOldVaultPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountUser) return;
    const suggestedName = accountUser.email.split('@')[0];
    setDisplayName(suggestedName);
    setHandle(sanitizeHandle(suggestedName, accountUser.uid));
  }, [accountUser?.uid]);

  const runAuth = async (event: React.FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    if (mode === 'register' && password.length < 12) {
      setLocalError('Your account password must be at least 12 characters.');
      return;
    }
    setBusy(true);
    try {
      await (mode === 'login' ? onLogin(email, password) : onRegister(email, password));
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const runProfileRegistration = async (event: React.FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    if (passphrase.length < 8) {
      setLocalError('Vault passphrase must be at least 8 characters.');
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setLocalError('Passphrases do not match.');
      return;
    }
    setBusy(true);
    try {
      await onCompleteRegistration({ displayName, handle, passphrase });
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to create profile.');
    } finally {
      setBusy(false);
    }
  };

  const cardClass =
    'w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-sm';
  const inputClass =
    'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';
  const errorMessage = localError || authError;

  if (accountUser && needsRegistration) {
    return (
      <main className="min-h-screen bg-white dark:bg-[#090D16] flex items-center justify-center p-6">
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <span className="font-display text-xl font-bold tracking-tight">Kestrel</span>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              Sign out
            </button>
          </div>
          <h1 className="mt-6 font-display text-2xl font-bold">Create your encrypted profile</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Your account password signs you in. This separate vault passphrase protects your private
            encryption key and is never sent to the server.
          </p>
          <form onSubmit={runProfileRegistration} className="mt-6 space-y-4">
            <label className="block text-xs font-medium">
              Display name
              <input
                className={`${inputClass} mt-1.5`}
                required
                maxLength={50}
                autoComplete="nickname"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
            <label className="block text-xs font-medium">
              Handle
              <div className="mt-1.5 flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5">
                <span className="text-sm text-slate-400">@</span>
                <input
                  className="w-full bg-transparent py-2.5 pl-1 text-sm focus:outline-none"
                  required
                  minLength={3}
                  maxLength={30}
                  autoComplete="username"
                  value={handle}
                  onChange={(event) =>
                    setHandle(event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
                  }
                />
              </div>
            </label>
            <label className="block text-xs font-medium">
              Vault passphrase (at least 8 characters)
              <input
                className={`${inputClass} mt-1.5`}
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
              />
            </label>
            <label className="block text-xs font-medium">
              Confirm vault passphrase
              <input
                className={`${inputClass} mt-1.5`}
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(event) => setConfirmPassphrase(event.target.value)}
              />
            </label>
            {errorMessage && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {errorMessage}
              </p>
            )}
            <button
              className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              type="submit"
              disabled={busy}
            >
              {busy ? 'Creating encrypted profile…' : 'Create encrypted profile'}
            </button>
          </form>
        </section>
      </main>
    );
  }

  if (accountUser && vault && requiresKeyRekey) {
    return (
      <main className="min-h-screen bg-white dark:bg-[#090D16] flex items-center justify-center p-6">
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h1 className="flex items-center gap-2 font-display text-xl font-bold">
              <Lock className="h-5 w-5 text-blue-600" />
              Upgrade E2EE Identity
            </h1>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="text-xs text-slate-500"
            >
              Sign out
            </button>
          </div>
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            This account uses legacy P-256 encryption. Rekey to ML-KEM-768 + X25519 to continue.
            Your old key will remain encrypted in the new vault so existing encrypted content stays
            readable.
          </p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setLocalError(null);
              try {
                await onRekeyIdentity(oldVaultPassphrase, passphrase);
                setOldVaultPassphrase('');
                setPassphrase('');
                setConfirmPassphrase('');
              } catch (error) {
                setLocalError(error instanceof Error ? error.message : 'Identity rekey failed.');
              } finally {
                setBusy(false);
              }
            }}
            className="mt-5 space-y-4"
          >
            <label className="block text-xs font-medium">
              Current vault passphrase
              <input
                className={`${inputClass} mt-1.5`}
                type="password"
                required
                autoComplete="current-password"
                value={oldVaultPassphrase}
                onChange={(event) => setOldVaultPassphrase(event.target.value)}
              />
            </label>
            <label className="block text-xs font-medium">
              New vault passphrase (at least 8 characters)
              <input
                className={`${inputClass} mt-1.5`}
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
              />
            </label>
            <label className="block text-xs font-medium">
              Confirm new vault passphrase
              <input
                className={`${inputClass} mt-1.5`}
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(event) => setConfirmPassphrase(event.target.value)}
              />
            </label>
            {passphrase !== confirmPassphrase && confirmPassphrase && (
              <p role="alert" className="text-sm text-red-600">
                Passphrases do not match.
              </p>
            )}
            {localError && (
              <p role="alert" className="text-sm text-red-600">
                {localError}
              </p>
            )}
            <button
              className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
              type="submit"
              disabled={busy || passphrase.length < 8 || passphrase !== confirmPassphrase}
            >
              {busy ? 'Rekeying identity…' : 'Rekey and continue'}
            </button>
          </form>
        </section>
      </main>
    );
  }

  if (accountUser && vault) {
    return (
      <main className="min-h-screen bg-white dark:bg-[#090D16] flex items-center justify-center p-6">
        <section className={cardClass}>
          <div className="flex items-center justify-between">
            <h1 className="flex items-center gap-2 font-display text-xl font-bold">
              <Lock className="h-5 w-5 text-blue-600" />
              Unlock E2EE Vault
            </h1>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="text-xs text-slate-500"
            >
              Sign out
            </button>
          </div>
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            Enter your vault passphrase to unlock private messages and encrypted posts.
          </p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setLocalError(null);
              try {
                await onUnlockVault(unlockPassphrase);
              } catch {
                setLocalError('Incorrect vault passphrase.');
              } finally {
                setBusy(false);
              }
            }}
            className="mt-5 space-y-4"
          >
            <input
              className={inputClass}
              type="password"
              required
              autoComplete="current-password"
              value={unlockPassphrase}
              onChange={(event) => setUnlockPassphrase(event.target.value)}
            />
            {localError && (
              <p role="alert" className="text-sm text-red-600">
                {localError}
              </p>
            )}
            <button
              className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white"
              disabled={busy}
            >
              Unlock vault
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-white dark:bg-[#090D16] flex items-center justify-center p-6">
      <section className={cardClass}>
        <div className="flex items-center justify-between">
          <span className="font-display text-xl font-bold tracking-tight">Kestrel</span>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
        <div className="mt-8 flex items-center gap-2 text-blue-600 dark:text-blue-400">
          <ShieldCheck className="h-5 w-5" />
          <span className="text-xs font-semibold tracking-wide">
            END-TO-END ENCRYPTED SOCIAL NETWORK
          </span>
        </div>
        <h1 className="mt-3 font-display text-3xl font-bold">
          {mode === 'login' ? 'Welcome back' : 'Create an account'}
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          {mode === 'login'
            ? 'Sign in with your email and password.'
            : 'Use a unique password with at least 12 characters.'}
        </p>
        <form onSubmit={runAuth} className="mt-6 space-y-4">
          <label className="block text-xs font-medium">
            Email
            <input
              className={`${inputClass} mt-1.5`}
              type="email"
              required
              maxLength={254}
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label className="block text-xs font-medium">
            Password
            <input
              className={`${inputClass} mt-1.5`}
              type="password"
              required
              minLength={mode === 'register' ? 12 : 1}
              maxLength={1024}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {errorMessage && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {errorMessage}
            </p>
          )}
          <button
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            type="submit"
            disabled={busy}
          >
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Register'}
            {!busy && <ArrowRight className="h-4 w-4" />}
          </button>
        </form>
        <p className="mt-5 text-center text-sm text-slate-600 dark:text-slate-300">
          {mode === 'login' ? 'New to Kestrel?' : 'Already have an account?'}{' '}
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              setMode(mode === 'login' ? 'register' : 'login');
            }}
            className="font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400"
          >
            {mode === 'login' ? 'Create account' : 'Sign in'}
          </button>
        </p>
      </section>
    </main>
  );
};
