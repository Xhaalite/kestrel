<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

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

Account passwords are scrypt-hashed. Browser sessions are random, stored server-side as SHA-256 digests, and sent in HttpOnly, SameSite cookies. The separate E2EE vault passphrase is used only in the browser to encrypt private keys and is not submitted to the server.

## Validation

```powershell
npm run lint
npm test
npm run build
npm audit
```
