---
readme: plugins/share-links/README.md
recordings: plugins/share-links/artifacts/share-links-create.txt, plugins/share-links/artifacts/share-links-list.txt, plugins/share-links/artifacts/share-links-revoke.txt
---

A read-only public link to one thread: `/share/<token>` is a plain HTML page anyone with the link can read, with no NOTREcode account. Text only, credentials and home paths redacted, behind a strict CSP; an optional passphrase, an optional expiry, and revocation that takes effect at once. Off by default, because publishing a thread outside the installation is a deliberate act.

## Use cases

1. **Show work in progress to someone without an account**: `notre share-links create <thread>` prints `/share/<token>` once; the page refreshes itself every 30 seconds while the agent keeps working, so a reviewer watches the thread instead of a pasted transcript.
2. **Freeze an answer for a bug report or a chat**: create the link with `--mode snapshot` and the page keeps the messages it had at creation; revoking it deletes those entries.
3. **Send a link that is useless if forwarded**: `--passphrase <text>` makes the page ask for a passphrase, hashed with PBKDF2-SHA256 and granted through an `HttpOnly; SameSite=Strict` cookie scoped to that one link.
4. **Close a link instead of waiting for it to expire**: `notre share-links revoke <id> --yes` turns it off for every viewer at once; an unknown, expired and revoked link all get the same 404 page, so nobody can probe which links existed.

## Key settings

1. `share-links.passphraseIterations`: PBKDF2-SHA256 rounds for a new passphrase hash (default 600 000); an existing hash keeps verifying under the cost it recorded.
2. `share-links.maxMessages` / `maxChars`: the newest messages a page shows (default 200) and characters per message before it is clipped (default 8 000).
3. `share-links.viewsPerMinute`: page opens one client address may make a minute (default 120), answered with 429 and `retry-after`; a live page's own refresh is not a view.
4. `share-links.wrongPassphrasesPer15Minutes`: wrong passphrases one link accepts before it answers 429 (default 5).
