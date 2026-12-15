---
readme: plugins/participants/README.md
recordings: plugins/participants/artifacts/participants-session.txt
---

A display name, a kind badge, a color and an optional avatar for every identity this installation sees — the local person, agents, paired devices, peers and services — plus a nickname each viewer may set for itself. Every renderer reads the same resolved profile, so a thread shows "Ada Lovelace" instead of `agent:librarian` or a did tail. On by default; nothing is stored until a profile is read.

## Use cases

1. **Read a thread without decoding ids**: each author line shows the person's name and a small kind badge (agent, device, peer, service), with initials and a stable color when no avatar is set.
2. **Make the harness call you by your name**: `notre participants set --name "Ada Lovelace" --color green` edits your own profile; `notre participants get` prints it back with the default it falls back to.
3. **Rename someone in your own view only**: `notre participants nickname agent:librarian Librarian` changes what you see (source `nickname`); the other participant, and every other viewer, keep their own name.
4. **Name a page of authors in one call**: `notre participants resolve --ids local --ids agent:librarian` answers profiles in the same order, at most 200 ids per call.
5. **Set an avatar once**: PNG, JPEG or WebP under the size limit, content-addressed by `sha256:`, served back only to a client whose profile still references the hash; a client without it renders initials and color.

## Key settings

1. `participants.maxAvatarBytes`: the largest avatar accepted (default 64 KiB); a bigger file is refused with the limit and the setting that raises it.
2. `participants.maxPeerProfiles`: how many peer profiles are kept (default 1 000); the oldest announcement is evicted first.
3. `participants.acceptPeerAvatars`: store an avatar a peer announces (default on). Turned off, peers keep their initials and color on this installation.
