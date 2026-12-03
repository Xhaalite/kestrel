# Security invariants and test coverage

Kestrel uses a same-origin Express API and SQLite rather than Firebase. Route handlers derive the acting account from a random HttpOnly session cookie; client-supplied owner IDs are never used to authorize writes.

## Authentication and sessions

- Passwords are scrypt-hashed with a random per-account salt. Passwords must contain at least 12 characters and are never returned by API routes.
- Session tokens contain 256 bits of random entropy. Only SHA-256 token digests are stored in SQLite. Sessions expire after seven days, and logout/account deletion revoke them.
- Session cookies are `HttpOnly`, `SameSite=Lax`, path-wide, and `Secure` in production.
- Unsafe API requests with an `Origin` header must match the configured `APP_ORIGIN` or the request's own origin. There is no cross-origin API/CORS configuration.
- Login and registration requests are rate limited. Unknown-email and wrong-password responses are identical.
- No email verification or password-reset delivery service is configured; do not expose this personal instance to public account registration without adding those controls.

## Data boundaries and validation

- Email addresses and password hashes are in the private `accounts` table. Vault key backups are in a separate `vaults` table and are returned only to the matching authenticated account.
- Private posts are returned only to their author. Other users cannot like or bookmark private posts.
- Messages are readable only by the two participants in the stored conversation. Message deletion is restricted to its sender; notification updates are restricted to their recipient.
- Profile/post authorship, follow edges, counters, and notification actors are derived or checked server-side.
- SQLite constraints enforce unique emails/handles, account relationships, nonnegative counters, no self-follows, and valid boolean states.
- Plaintext posts are limited to 280 characters; encrypted post payloads to 1200; encrypted messages to 8192; media upload size and MIME type are allow-listed.
- Link preview URLs use HTTP(S) only. Preview fetches reject non-public DNS results, pin connections to the validated address, and revalidate each redirect; response size and total fetch time are limited. Stored metadata is validated again when read so old unsafe previews are not rendered.
- SQL values are always bound parameters. User-controlled values are not interpolated into SQL identifiers or statements.

## Automated regression checks

`npm test` starts the API against a temporary SQLite database and exercises registration validation, duplicate accounts, generic login errors, secure session use, origin rejection, account/profile registration, post limits and privacy, link preview safety, server-derived hashtags, self-follow rejection, conversation membership, sender-only message deletion, notification privacy, logout, and account-purge cascading.

See `README.md` for local setup, data storage, backups, and the supported single-instance deployment model.
