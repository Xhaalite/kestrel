import type { FormEventHandler } from 'react';
import { X } from 'lucide-react';

interface UnlockVaultModalProps {
  passphrase: string;
  error: string | null;
  onPassphraseChange: (passphrase: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onClose: () => void;
}

export function UnlockVaultModal({
  passphrase,
  error,
  onPassphraseChange,
  onSubmit,
  onClose,
}: UnlockVaultModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-bold">Unlock E2EE Vault</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Enter your Vault Passphrase to decrypt private messages and encrypted notes on this
          device.
        </p>
        <input
          type="password"
          required
          autoFocus
          value={passphrase}
          onChange={(event) => onPassphraseChange(event.target.value)}
          placeholder="Vault passphrase"
          className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
        />
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button
          type="submit"
          className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
        >
          Unlock Private Keys
        </button>
      </form>
    </div>
  );
}
