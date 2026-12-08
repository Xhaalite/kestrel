import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { removeLegacyKeyCache } from './lib/crypto.ts';
import './index.css';

void removeLegacyKeyCache().catch((error: unknown) => {
  console.warn('Could not remove the old Kestrel key cache.', error);
});

createRoot(document.getElementById('root')!).render(<App />);
