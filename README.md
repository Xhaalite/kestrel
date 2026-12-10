# Kestrel

Personal social-networking project with encrypted direct messages, email/password accounts, and a local SQLite database.

## Requirements and local setup

**Prerequisites:** Node.js 22.13 or newer and npm.

```powershell
npm ci
npm run dev
```

The development server listens on IPv4 loopback at `http://localhost:3000`. New accounts use an email address and a password of at least 12 characters. Email delivery and address verification are not configured, so only create accounts for a trusted local instance.

## Run with Docker

**Prerequisite:** Docker Engine with the Docker Compose plugin.

Build and start the production container:

```powershell
docker compose up --build -d
docker compose ps
```

Open `http://localhost:3000`. The container health check queries `/api/health`.
Compose publishes the port on IPv4 loopback by default. Set `BIND_ADDRESS` explicitly if a deployment needs to publish on a different interface.
The runtime uses the official Node.js Debian Trixie slim image and applies
available Debian package updates during the build. To refresh both the base
image and cached package-update layer, run `docker compose build --pull --no-cache`
before restarting the container and scanning the new image.
Compose persists the SQLite database and uploaded media in separate named volumes.
To stop the app without deleting its data, run `docker compose down`. To delete
the app and its data, run `docker compose down --volumes`.

To use a different port or configure the public HTTPS origin, set `PORT` and
`APP_ORIGIN` in the environment before starting Compose. For example, in
PowerShell:

```powershell
$env:PORT = "8080"
$env:APP_ORIGIN = "https://kestrel.example.com"
docker compose up --build -d
```

## Data and configuration

- SQLite database: `data/kestrel.sqlite` by default; override with `DATABASE_PATH`.
- Uploaded media: `uploads/`.
- Server port: `PORT` (defaults to `3000`).
- For a production HTTPS deployment, set `APP_ORIGIN` to the exact public origin (for example `https://kestrel.example.com`). Production cookies are marked `Secure`.

The database has relational tables and foreign-key cascades for accounts, sessions, profiles, posts, follows, likes, bookmarks, conversations, messages, and notifications. Keep the database and `uploads/` directory backed up together. SQLite is intended for this single-instance personal project; do not run multiple server instances against a shared SQLite file.

Keep registration on a trusted instance. Use HTTPS and set `APP_ORIGIN` to the public origin when running behind a reverse proxy. Newly created database and upload files use owner-only permissions on platforms that support POSIX modes. Review permissions on existing files and use Windows ACLs where applicable.

Attachments are shared through their post or message. A public post or profile image is readable by signed-in users, and a DM attachment is readable by its sender and recipient. Unpublished uploads and private-post attachments are readable by their owner. Removing a message also removes its attachment from the recipient's access unless another message still shares it. Existing attachments that point to external URLs or another account's upload are hidden.

Use **Fetch link preview** when you want Kestrel to contact a public link from the composer. Link previews display text and the destination hostname. URLs already submitted to a preview service or content already delivered in a notification cannot be recalled.

Account passwords remain scrypt-hashed. Browser sessions are random, stored server-side as SHA-256 digests, and sent in HttpOnly, SameSite cookies. Password login is protected by HTTPS in production; ECDH/KEM is not a password-authentication mechanism. The separate E2EE vault passphrase is used only in the browser to encrypt private keys and is not submitted to the server.

Unlocked vault keys stay in the current page's memory. Reloading the page requires the vault passphrase again. Kestrel requests removal of its old IndexedDB key cache when the page loads. After updating, close other Kestrel tabs and reload to let the browser finish cleanup. Previously copied browser profiles or backups can still contain those keys.

New E2EE identities use the X-Wing hybrid KEM (ML-KEM-768 + X25519), with AES-GCM-256 content encryption. Existing P-256 identities must rekey with their current vault passphrase; their legacy key is retained inside the newly wrapped vault so old ciphertext remains readable. New direct messages require hybrid identities at both endpoints; private posts use the author's hybrid identity. This uses the existing SQLite text columns, so no database schema migration is required.

## Frontend structure

`src/App.tsx` owns authentication, account data, application state, and the callbacks that connect UI actions to the API. The authenticated interface is composed from focused components in `src/components/`: navigation and discovery rails, individual feed and notification views, reusable post cards/feeds, and standalone compose/thread/vault dialogs. Existing feature components handle onboarding, profiles, direct messages, and data sovereignty.

When adding UI, keep state and service calls in the app layer unless a component owns a self-contained interaction; pass typed data and callbacks into presentation components.

Before sending a direct message to someone on a device for the first time, compare the full recipient-key fingerprint shown in the conversation with that person through a separate trusted channel, then enter it to verify. Kestrel pins verified fingerprints in that browser's local storage and blocks sending if the recipient key changes until it is verified again. A fingerprint served by the same Kestrel instance is not an independent verification source. This protects against directory-data substitution, not a server that can also replace the application code.

## Validation

```powershell
npm run lint
npm test
npm run build
npm audit
```
