# Kestrel

Personal social-networking project with encrypted direct messages, email/password accounts, and a local SQLite database.

## Requirements and local setup

**Prerequisites:** Node.js 22.13 or newer and npm.


```powershell
npm ci
npm run dev
```

The app runs at `http://localhost:3000`. New accounts use an email address and a password of at least 12 characters. Email delivery and address verification are not configured, so only create accounts for a trusted local instance.

## Data and configuration

- SQLite database: `data/kestrel.sqlite` by default; override with `DATABASE_PATH`.
- Uploaded media: `uploads/`.
- Server port: `PORT` (defaults to `3000`).
- For a production HTTPS deployment, set `APP_ORIGIN` to the exact public origin (for example `https://kestrel.example.com`). Production cookies are marked `Secure`.

The database has relational tables and foreign-key cascades for accounts, sessions, profiles, posts, follows, likes, bookmarks, conversations, messages, and notifications. Keep the database and `uploads/` directory backed up together. SQLite is intended for this single-instance personal project; do not run multiple server instances against a shared SQLite file.

Account passwords remain scrypt-hashed. Browser sessions are random, stored server-side as SHA-256 digests, and sent in HttpOnly, SameSite cookies. Password login is protected by HTTPS in production; ECDH/KEM is not a password-authentication mechanism. The separate E2EE vault passphrase is used only in the browser to encrypt private keys and is not submitted to the server.

New E2EE identities use the X-Wing hybrid KEM (ML-KEM-768 + X25519), with AES-GCM-256 content encryption. Existing P-256 identities must rekey with their current vault passphrase; their legacy key is retained inside the newly wrapped vault so old ciphertext remains readable. New direct messages require hybrid identities at both endpoints; private posts use the author's hybrid identity. This uses the existing SQLite text columns, so no database schema migration is required.

## Validation

```powershell
npm run lint
npm test
npm run build
npm audit
```
