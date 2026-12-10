# Security invariants and test coverage

Kestrel uses a same-origin Express API and SQLite rather than Firebase. Route handlers derive the acting account from a random HttpOnly session cookie; client-supplied owner IDs are never used to authorize writes.

## Authentication and sessions

- Passwords are scrypt-hashed with a random per-account salt. Passwords must contain at least 12 characters and are never returned by API routes.
- Login remains password authentication (scrypt over HTTPS), not ECDH/KEM. ECDH and KEM algorithms establish encryption keys; they do not replace password verification.
- Session tokens contain 256 bits of random entropy. Only SHA-256 token digests are stored in SQLite. Sessions expire after seven days, and logout/account deletion revoke them.
- Session cookies are `HttpOnly`, `SameSite=Lax`, path-wide, and `Secure` in production.
- WebSocket sends and receives revalidate the session, and an idle sweep closes expired or revoked sessions. Connection, message, and outbound buffer limits bound realtime resource use.
- Unsafe API requests with an `Origin` header must match the configured `APP_ORIGIN` or the request's own origin. There is no cross-origin API/CORS configuration.
- Login and registration requests are rate limited. Unknown-email and wrong-password responses are identical.
- No email verification or password-reset delivery service is configured; do not expose this personal instance to public account registration without adding those controls.

## End-to-end encryption

- New identities use X-Wing, combining ML-KEM-768 (NIST FIPS 203) and X25519, through the pinned `@noble/post-quantum` implementation. Each message/post has a random AES-GCM-256 content key, wrapped to each intended account using a fresh hybrid-KEM capsule and HKDF-SHA-256.
- New encrypted payloads are not sent unless every intended account has a hybrid identity. Existing P-256 accounts must rekey using their old vault passphrase. The previous private key remains passphrase-wrapped in the vault, and historical P-256 ciphertext is decrypted locally; it is not rewritten or migrated on the server.
- Key rotation archives earlier private keys within the passphrase-encrypted vault so existing payloads remain readable. The server stores only public key descriptors and encrypted private-key bundles. This uses existing SQLite text columns; no schema migration is performed.
- Key rotation atomically compares the previous public descriptor before updating the directory and vault. A stale tab must reload before retrying.
- `@noble/post-quantum`'s hybrid construction follows the X-Wing draft, and the library reports no independent security audit. Its pure JavaScript implementation does not claim constant-time execution. Treat this as a cryptographic risk, keep dependencies pinned, and do not claim formal side-channel resistance.
- Public-key descriptors are server-hosted and not signed by an independent identity key. Before sending a DM, the client requires the sender to compare the recipient's full key fingerprint through a separate trusted channel and enter it; the matching descriptor fingerprint is pinned in browser local storage. A changed key blocks sending until it is independently verified again. This protects against directory-data substitution but not a compromised server that can also replace the client application code.
- Private posts and the sender's copy of a new DM use the public key from the unlocked local identity. The DM recipient key still comes from the server directory, so the client-side out-of-band fingerprint pin is required before encapsulating a message key. The current DM envelope does not independently authenticate the sender.
- Unlocked vault keys stay in page memory. Startup removes the obsolete IndexedDB key cache, and reloading requires another unlock.

## Data boundaries and validation

- Email addresses and password hashes are in the private `accounts` table. Vault key backups are in a separate `vaults` table and are returned only to the matching authenticated account.
- Private posts are returned only to their author. Other users cannot like or bookmark private posts.
- Messages are readable only by the two participants in the stored conversation. Message deletion is restricted to its sender; notification updates are restricted to their recipient.
- Attachment writes accept local upload paths scoped to their owner. Plaintext media is visible to other signed-in accounts through a public post or profile, and encrypted media through a DM addressed to the viewer. Authenticated API responses use `Cache-Control: no-store`.
- Private posts suppress reply and repost notifications and discard link previews. Conversation participants, attachment filenames, timestamps, and social counters can still reveal activity metadata.
- Profile/post authorship, follow edges, counters, and notification actors are derived or checked server-side.
- SQLite constraints enforce unique emails/handles, account relationships, nonnegative counters, no self-follows, and valid boolean states.
- Plaintext posts are limited to 280 characters; encrypted post payloads to 1200; encrypted messages to 8192; media upload size and MIME type are allow-listed.
- Link preview URLs use HTTP(S) only. Preview fetches reject non-public DNS results, pin connections to the validated address, and revalidate each redirect; response size and total fetch time are limited. Stored metadata is validated again when read so old unsafe previews are not rendered.
- The composer fetches previews on request, and readers do not automatically load remote preview images. Rate and concurrency limits bound selected operations. Instance-level disk usage and sustained traffic still need operating-system or reverse-proxy limits.
- SQL values are always bound parameters. User-controlled values are not interpolated into SQL identifiers or statements.
- The development listener and default Compose publication bind to IPv4 loopback. Vite denies static reads of the data and upload directories and the configured SQLite database and its sidecars.

## Automated regression checks

`npm test` starts the API against a temporary SQLite database and exercises registration validation, duplicate accounts, generic login errors, secure session use, origin rejection, account/profile registration, post limits and privacy, link preview safety, server-derived hashtags, self-follow rejection, conversation membership, sender-only message deletion, notification privacy, logout, and account-purge cascading.

See `README.md` for local setup, data storage, backups, and the supported single-instance deployment model.
