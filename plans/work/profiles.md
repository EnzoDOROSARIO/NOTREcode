> Status (2026-11-27): **Partly landed**. A–E (profiles, exposure, built-in, signed peer profile, authors): olrmvxlo, oklstksk, xwtzllxp, pnsxvwpz, xsopnvmo, onyttppk, owwluqys; F–H not independently confirmed.

# Plan: participant profiles (display name, avatar, kind badge) — `participants.*`

Base `main@origin` (`65d861bc`+). Planner: p-profiles. Executors: DeepSeek Flash, brief
`.agents/skills/plan-and-delegate/references/executor-brief.md` (11 rules). Workspaces: `node tooling/agent-workspace/main.ts <name>`.

## 1. Goal and evidence

Every author, watcher and client shows a human name, a kind badge and an optional avatar, Tailscale-style: a sensible
default, editable by the identity's owner, carried across federation, with a local nickname override.
What exists today (all measured with `rg` on main@origin):
1. `Participant = {id, kind, installation?, onBehalfOf?}` (`packages/kernel/src/invocation.ts:31`); kinds
   `human|agent|bot|service|webhook|mcp|automation|worker` (`vocabulary.ts:14`). No name anywhere on it.
2. Ids by source: local person `config.participant` (default `{id:'local',kind:'human'}`); `server.tokens[].participant`
   (`runtime/src/config.ts:38`, free id); paired device = its `did:key` (`relay/src/contracts.ts:14` `Device.name`);
   agent `agent:<preset>` (`federation/src/sharing.ts:179`, sessions `:349`); run `run:<id>`; peer = any id with
   `installation` = the sender's did (`federation/src/participant.ts`). Installations have **no name** (`installation.info` = `{did,url}`).
3. Names today: presence takes a self-declared `name` (`presence/src/contracts.ts:28`, ≤80) and derives
   `WatcherKind human|device|agent|peer|service` (`presence/src/plugin.ts:46 kindOf`); members store `Membership.name`
   per org; pairing shows the joiner's `name`. Renderers strip `agent:` (`apps/web/src/web/timeline.ts:93`,
   `apps/tui/src/app/timeline.ts:72`) or print `kind:id` (`apps/cli/src/message-text.ts:21`); backlog prints raw ids.
4. **`profiles.*` is taken** (config profiles, `plugins/config/src/profile-contracts.ts:70-246`). This plan uses
   `participants.*` and a new plugin `plugins/participants` (`rg "id: 'participants\."` → 0 hits).
5. Remote visibility (`.tmp/plans/remote-visibility.md`): only B1 (exposure of `server.clients`) landed; `Hello.client`,
   the registry and `plugins/server-clients` are not on main. Its list renders names from this plan once both land (step H3).

## 2. Design (decisions; questions in §8)

1. **Profile** (resolved view, Schema in `plugins/participants/src/contracts.ts`):
   `{ participant, installation: NullOr(String), kind: ProfileKind, name, defaultName, source, nickname: NullOr,
   color: NullOr(AvatarColor), avatar: NullOr({hash, mediaType}), initials, updatedAt: NullOr(Int) }`.
   `ProfileKind = Literals(['human','agent','device','peer','service'])` (same names as presence's `WatcherKind`).
   `source = Literals(['nickname','custom','peer','default'])`; `name` = nickname ?? custom ?? peer-announced ?? default.
2. **Defaults** (pure `defaults.ts`): local person → `USER` env read once via `Config.string('USER')` else the id;
   `agent:<p>` → `<p>`; `run:<id>` → `agent run`; `did:` id → device name from the stored device row (step A5) else
   `device ·<last 6 of did>`; peer (installation set) → `<id>@<last 6 of installation>`; others → id. Host name is
   **not** in the default (it is `@admin` data in `server.clients`). Initials: first letters of the first two words of
   `name`, else first two chars, upper-cased (port `watching.js:99`). Color default: `AvatarColor` picked by FNV-1a of
   the participant id modulo palette length.
3. **Who edits what** (authz, rule 1): `participants.set` edits only the caller's own row (id from `CurrentInvocation`,
   never a field); refused for a caller with `installation` set (a peer edits at home). `participants.setFor` edits a
   **local** identity (token participant, device, `agent:*`) — `@admin` group plus an in-plugin check that the
   target has no `installation`. `participants.nickname` writes a row keyed `(viewer, participant)`: only the caller's
   own view changes. `null` in any field clears it back to the default (the reverse of every write).
4. **Federation**: `participants.announce` is a peer-only operation (`allowPeerOperations`, `resourceKind:'thread'`,
   `resourceField:'resource'`, `requires:'messages.list'` — only a peer holding a capability on a thread here may
   write, as `threads.get` does at `federation/src/sharing.ts:79`). It stores the **signed caller's** profile
   (`source:'peer'`, keyed `(installation, id)`), never a field-named participant. Sent by the participants plugin
   after `capabilities.accept` (finalize observe) and after the caller's own `participants.set`, once per held
   capability host (`capabilities.list`, bounded 50). Peer rows capped at `maxPeerProfiles` (default 1000, LRU by `updatedAt`).
5. **Avatars**: content-addressed rows `participant_avatars(hash TEXT PK 'sha256:<hex>', media_type, bytes BLOB)` in
   the plugin's SQLite; PNG/JPEG/WebP only, sniffed by magic bytes (SVG refused: script surface), ≤ `maxAvatarBytes`
   (default 64 KiB). Input is base64. Served by `participants.avatar({hash})` only when some profile references the
   hash (no blob oracle); unreferenced rows are deleted in the same transaction as the write that dropped them. No URL
   field exists: nothing is ever fetched from the web. Clients without the avatar render initials + color.
6. **Operations** (all `kind` + exposure + authz):

| id | kind | group | reads/writes | denial test |
|---|---|---|---|---|
| `participants.get` | query | `@default` | one profile (default: caller) | — (read of an id the caller holds) |
| `participants.resolve` | query | `@default` | batch ≤200 ids → profiles, same order | input of 201 ids → `ParticipantsInputInvalid` |
| `participants.set` | mutation | `@default` | caller's own `name≤60 / color / avatar` | peer caller → `ParticipantsDenied` |
| `participants.setFor` | mutation | `@admin` | a local identity | `@default` token refused at server; peer target refused in plugin |
| `participants.nickname` | mutation | `@default` | `(caller, participant)` row | bob's nickname invisible to alice |
| `participants.list` | query | `@admin` (rule 11) | every stored profile row | `@default` token refused |
| `participants.avatar` | query | `@default` | `{hash}` → `{mediaType, base64}` | unreferenced hash → `ParticipantsNotFound` |
| `participants.announce` | mutation | none (peer allowlist only) | signed peer's own row | non-peer caller → `ParticipantsDenied` |

   Errors: `ParticipantsDenied`, `ParticipantsNotFound`, `ParticipantsInputInvalid`, `ParticipantsStorageFailure`,
   each `{message, hint}` (`Schema.TaggedError`, like `presence/src/contracts.ts:63-79`). CLI: generated
   `mao participants get|resolve|set|set-for|nickname|list` via `exposeTools` (render lines like presence `:60`).
7. **Rendering**: renderers take a plain `ReadonlyMap<string, AuthorName>` (`{name, kind, initials, color}`), so
   apps/web, apps/tui and apps/cli need no package dependency; they fetch with
   `invokeEncoded('participants.resolve', …)` and decode only those fields; `UnknownOperation` → empty map (plugin
   off = today's labels), any other error propagates (rule 4).

## 3. Chunks

| Chunk | Executor | After | Files (only these) |
|---|---|---|---|
| A core plugin | 1 | — | `plugins/participants/**` (new) except `ui/`, `src/peer.ts` |
| B exposure (own commit) | 2 | — | `packages/runtime/src/exposure.ts`, `apps/cli/test/remote-coverage.test.ts` |
| C builtin wiring | 2 | A, remote-visibility B2 landed | `packages/runtime/src/builtins.ts`, `packages/runtime/package.json`, `pnpm-lock.yaml` (install only) |
| D federation announce | 1 | A | `plugins/participants/src/peer.ts` (new), `plugins/participants/src/plugin.ts` (2 lines), `plugins/participants/test/peer.test.ts` (new) |
| E renderers | 3 | — | `apps/web/src/web/timeline.ts`, `apps/web/src/web/participant-chip.ts` (new), `apps/web/test/timeline.test.ts`, `apps/tui/src/app/timeline.ts`, `apps/tui/test/timeline.test.ts` (or nearest existing), `apps/cli/src/message-text.ts`, `apps/cli/src/commands/{threads,thread-messages}.ts`, `apps/cli/src/thread-digest.ts`, `apps/cli/test/message-names.test.ts` (new) |
| F presence + inbox | 4 | A | `plugins/presence/src/plugin.ts`, `plugins/presence/ui/watching.js`, `plugins/presence/test/presence.test.ts`, `plugins/inbox/src/plugin.ts`, `plugins/inbox/test/<mentions test>` |
| G Settings › Profile | 1 | A, D | `plugins/participants/ui/profile.js` (new), `plugins/participants/src/plugin.ts` (contributeUi), `plugins/participants/test/ui.test.ts`, `plugins/participants/artifacts/**` |
| H lead wiring | lead | other session landed | `apps/web/src/web/views/thread-view.ts`, `apps/tui/src/app/update.ts`, `apps/web/src/web/views/thread-list.ts`, server-clients panel |

## 4. Steps

### Chunk A — `plugins/participants` (executor 1, commit `feat(participants): display names, avatars and kind badges per participant`)
1. Scaffold from `plugins/presence` (`package.json` name `@maocode/participants`, exports `.`, `./contracts`,
   `./settings`; deps kernel, mcp, docklayout, storage-sqlite, federation (contracts only), effect — all `workspace:*`
   or `catalog:`, no new external package). Then `pnpm install --offline` in your workspace: it only adds the new
   importer to `pnpm-lock.yaml`; keep that hunk in your commit (the lead regenerates the lockfile when integrating, rule
   "generated by source"). Check: `pnpm exec vitest run plugins/participants` runs (0 tests yet, no resolve error).
2. `src/contracts.ts`: §2.1 schemas, `AvatarColor = Literals(['cobalt','green','amber','red','ink','violet'])`,
   `Name = Schema.Trimmed.check(isNonEmpty(), isMaxLength(60))`, `AvatarInput = {mediaType: Literals(['image/png',
   'image/jpeg','image/webp']), base64: String.check(isMaxLength(Math.ceil(maxAvatarBytes*4/3)+4))}`, the 4 errors, the 8
   operations of §2.6 with descriptions (writes: "Runs only when the user asked."). `operations` array export.
3. `src/settings.ts`: `ParticipantsOptions = {maxAvatarBytes: Int 1024..262144 default 65536, maxPeerProfiles: Int
   default 1000, acceptPeerAvatars: Boolean default true}` (Schema defaults, like `presence/src/settings.ts`).
4. `src/defaults.ts` (pure, no Effect services): `kindOf`, `defaultNameOf({participant, localUser, deviceName})`,
   `initialsOf(name)`, `colorOf(id)` (FNV-1a 32-bit), `sniffImage(bytes): 'image/png'|'image/jpeg'|'image/webp'|undefined`
   (PNG `89 50 4E 47`, JPEG `FF D8 FF`, WebP `RIFF....WEBP`). Test `test/defaults.test.ts` first (red: import error):
   `agent:librarian`→`librarian`/agent; `run:9`→`agent run`; `did:key:z…abcdef`→`device ·abcdef`/device;
   `{id:'alex',installation:'did:key:z…123456'}`→`alex@123456`/peer; `localUser 'astahmer'` for `local`;
   `initialsOf('Ada Lovelace')`='AL', `('librarian')`='LI'; `colorOf` stable across two calls; `sniffImage` of an SVG
   text → undefined.
5. `src/store.ts`: tables created lazily on first call (like `presence/src/store.ts`):
   `participant_profiles(participant, installation DEFAULT '', name, color, avatar_hash, updated_at, PK(participant,installation))`,
   `participant_nicknames(viewer, participant, installation, name, PK(viewer,participant,installation))`,
   `participant_avatars(hash PK, media_type, bytes)`, `participant_devices(did PK, name)` (filled by observing
   `devices.pair`/`devices.confirm` finalize when the relay plugin is loaded, `whenLoaded`). Every SQL failure →
   `ParticipantsStorageFailure` with hint "check the SQLite file at <dataDir>" mapped **at the call** (rule 5).
6. `src/plugin.ts` `makeParticipantsPlugin(options)`: impls for every op; `Digest` from `effect/crypto`
   (`Digest.layerWebCrypto`, as `plugins/artifacts/src/plugin.ts:159`) for `sha256:`; avatar write = sniff ≠ declared
   type or size > max → `ParticipantsInputInvalid` (hint: "use a PNG, JPEG or WebP under N KiB"); `setFor` refuses a
   target with `installation`; `set`/`nickname` take the caller from `CurrentInvocation`; `exposeTools` entries.
7. Tests `test/participants.test.ts` (copy the harness of `presence/test/presence.test.ts:1-40`, real SQLite in a temp
   dir). Each red first by writing it before the impl:
   1. `get` with no row → default name, `source:'default'`, kind from §2.2.
   2. alice `set {name:'Alice B'}` → alice `get` → `Alice B`/`custom`; `set {name:null}` → back to default.
   3. bob `nickname {participant:'alice', name:'Al'}` → bob sees `Al`/`nickname`, alice still sees `Alice B`.
   4. peer caller (`installation:'did:key:zX'`) `set` → `ParticipantsDenied`; `setFor` on a peer target → denied.
   5. avatar: 1×1 PNG bytes → `avatar.hash` starts `sha256:`; `avatar({hash})` round-trips base64; SVG bytes declared
      `image/png` → `ParticipantsInputInvalid`; 70 KiB → invalid; after `set {avatar:null}` the hash → `ParticipantsNotFound`
      and `SELECT COUNT(*) FROM participant_avatars` = 0.
   6. `resolve` of 201 ids → `ParticipantsInputInvalid`; of `['agent:x','local']` keeps order.
   7. storage failure: drop `participant_profiles` mid-test, make it a view (`CREATE VIEW participant_profiles AS SELECT 1`)
      → `set` fails `ParticipantsStorageFailure` (never succeeds silently, rule 4).
   Done: `pnpm exec vitest run plugins/participants` → all pass.

### Chunk B — exposure (executor 2, commit `feat(runtime): expose participants reads to clients, admin edits to @admin`)
1. `packages/runtime/src/exposure.ts`: add to `clientOperations` (`:7`) with a comment line: `participants.get`,
   `participants.resolve`, `participants.set`, `participants.nickname`, `participants.avatar`. Add to
   `adminOperations` (`:204`): `participants.setFor`, `participants.list` (comment: "edits another identity; lists
   every participant (rule 11)"). `participants.announce` goes in **no** group.
2. `apps/cli/test/remote-coverage.test.ts`: new `it` after `:141` pinning: the 5 in `exposureOf(['@default'])`; the 2
   absent from `@default` and `@default+@ui`, present with `@admin`; `participants.announce` absent from all three.
   Red: run before step 1 → fails on `participants.get`. Done: `pnpm exec vitest run apps/cli/test/remote-coverage.test.ts`.

### Chunk C — built-in (executor 2, after remote-visibility B2 lands; else the lead merges `builtins.ts`)
1. `builtins.ts`: a `builtin({ id:'participants', enabledByDefault: true, config: ParticipantsOptions, manifest:
   {name:'Participants', capabilities:{operations:[…8 ids]}}, load: async c => [(await import('@maocode/participants'))
   .makeParticipantsPlugin(c)] })` right after the presence entry (`:465`); comment: on by default, setup does no I/O.
2. `package.json`: `"@maocode/participants": "workspace:*"`; lead runs `pnpm install --offline`.
3. Done: `pnpm exec vitest run packages/runtime/test/config.test.ts` and `node --run lint:unused` → pass.

### Chunk D — federation (executor 1, commit `feat(participants): a peer's profile travels with its signed identity`)
1. `src/peer.ts`: `whenLoaded(allowPeerOperations({ name:'participants', entries:[{operation:'participants.announce',
   resourceKind:'thread', resourceField:'resource', requires:'messages.list'}] }))`; an `observe` on
   `capabilities.accept` that calls `peers.call({resource, operation:'participants.announce', input:{resource, name,
   color, avatar}})` with the caller's own profile; same after `participants.set` for ≤50 `capabilities.list` hosts.
   A failed announce is logged as one span event `participants announce` (host, outcome), never fails the user's write.
2. `participants.announce` impl: caller must have `installation` (else `ParticipantsDenied`); drop the avatar when
   `acceptPeerAvatars` is false; evict beyond `maxPeerProfiles` oldest-first.
3. Test `test/peer.test.ts` with two kernels from `plugins/federation/src/node.ts` (`participant(name)` helper `:90`),
   pattern of `plugins/members/test/federation.test.ts`: B accepts A's thread capability → A's `get` of B's
   participant shows B's name/`peer`; a peer without a capability on that thread → refused by the allowlist; a local
   caller invoking `announce` → `ParticipantsDenied`. Done: `pnpm exec vitest run plugins/participants`.

### Chunk E — renderers (executor 3, commit `feat(clients): show display names for message authors`)
1. `apps/web/src/web/participant-chip.ts` (new, Foldkit helper, YumCSS `css()` tokens only): `AuthorName` type,
   `chip(h, author)` = 24 px circle with initials (or `<img>` from a `data:` URL when the page cached the avatar),
   `aria-label` = name, kind badge text `agent|device|peer|service` (none for human). Phone: inline, no hover-only info.
2. `apps/web/src/web/timeline.ts`: `TimelineInput.names?: ReadonlyMap<string, AuthorName>`; `nameOf(id)` becomes
   `names?.get(id)?.name ?? id.replace(/^agent:/, '')` (both call sites `:102`, `:134`). Optional: callers that pass
   nothing render exactly as today. Test in `apps/web/test/timeline.test.ts`: with `names` mapping `agent:librarian`→
   `Librarian` the Prose item author is `Librarian`; without, `librarian` (red: the first assertion before the change).
3. `apps/tui/src/app/timeline.ts`: same optional `names` input at `:96` and `:100`; one test.
4. `apps/cli/src/message-text.ts`: `authorOf(message, names?)` → `name (kind:id)` when a name differs from the id,
   else today's `kind:id`; `line`/`timedLine` take `names?`. `threads.ts:63`, `thread-messages.ts:38,79`,
   `thread-digest.ts:88`: resolve the page's distinct author ids once per page via `invokeEncoded('participants.resolve')`,
   decode `{participant, name, kind}` only, `UnknownOperation` → no names. Test `message-names.test.ts`: pure
   `authorOf` cases + one `line`. Recorded CLI outputs in `apps/cli/test/**/recordings` must not change when the
   plugin is off; run `pnpm exec vitest run apps/cli/test` and inspect any snapshot diff (do not update blindly).
5. Done: `pnpm exec vitest run apps/web/test/timeline.test.ts apps/cli/test/message-names.test.ts apps/tui` → pass.

### Chunk F — presence + inbox (executor 4, commit `feat(presence): watchers and mentions show display names`)
1. `presence/src/plugin.ts`: after building `watchers`, one `invokeEncoded('participants.resolve', {ids})` and set
   `name` from it when the watcher sent none; catch only `ResolutionError`/`UnknownOperation` (as `:165`). Test: with
   the participants plugin loaded and alice `set {name:'Alice B'}`, bob's `presence.list` shows `name:'Alice B'`;
   without it, `name: null` (unchanged). Red before the change.
2. `watching.js`: no change in v1 beyond reading `name` (already `labelOf`).
3. `inbox/src/plugin.ts:341`: title `${authorName} mentioned you in ${thread.title}` where `authorName` comes from
   one resolve call (fallback: today's text). Test in the existing inbox mentions test file.
   Done: `pnpm exec vitest run plugins/presence plugins/inbox`.

### Chunk G — Settings › Profile (executor 1, after A, D; commit `feat(participants): edit your profile in Settings`)
1. `ui/profile.js`: a `settings.sections` SlotItem Module (same API as `presence/ui/watching.js`, per remote-visibility
   lead decision 2: plugin modules stay Foldkit v1 until plans/30 phase 2): name field (default shown as placeholder),
   6 color swatches (44 px targets), avatar file input → base64 (≤ maxAvatarBytes checked client-side too), "Reset"
   per field (sends `null`), a "Nicknames" list with remove. 390 px: single column.
2. Test `test/ui.test.ts` (copy `plugins/members/test/ui.test.ts`): the SlotItem is registered for `settings.sections`.
   Screenshots desktop + phone into `plugins/participants/artifacts/` with `MAOCODE_SCREENSHOTS=1` (verify-maocode skill).

### Chunk H — lead (after the other session's web edits land)
1. `thread-view.ts:492` / `apps/tui/src/app/update.ts:34`: resolve author ids on thread open, pass `names`.
2. `thread-list.ts`: "started by" = chip of `createdBy` (resolve per page).
3. remote-visibility D panel: name + kind badge from `participants.resolve` next to `client.name`/host.

## 5. Do not touch
`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/**`, `.agents/skills/**`, `AGENTS.md`, `PRINCIPLES.md`, remote-visibility chunk
files (`packages/transport/**`, `plugins/server-clients/**`, `packages/runtime/src/{profiles,server}.ts`), effect-ui
files (`apps/web/src/web/effect-ui/**`, `apps/web/src/vite-config.ts`), `plugins/config/**` (owns `profiles.*`),
`packages/kernel/**` (no kernel change: a name is plugin data), `packages/design/**` (palette: §8 Q3), other chunks' files.

## 6. Done criteria (lead, after all chunks)
1. `pnpm exec vitest run plugins/participants plugins/presence plugins/inbox apps/cli/test/remote-coverage.test.ts apps/cli/test/message-names.test.ts apps/web/test/timeline.test.ts` → all pass.
2. `node --run typecheck` → 0 errors; `node --run lint` (ratchet, knip caps) → pass; `pnpm exec oxfmt --check` on changed files.
3. `mao participants set --name "Alex"` then `mao threads show <id>` prints `Alex (human:local)` on human lines.

## 7. Traps
1. `node --run <script>`, never `pnpm run`; arguments after `--`. 2 s default test timeout; rerun a timeout alone.
2. No `node:*` imports (`os.userInfo` is out: `Config.string('USER')`; crypto via `effect/crypto`).
3. A new workspace package needs the lead's `pnpm install --offline`; `lint:unused` fails on an unused export or dep.
4. `ParticipantKind` is a registry type: don't widen `Participant`; `ProfileKind` is a separate Schema.
5. CLI recordings: a name column change alters snapshots only when the plugin is on in the fixture; check before updating.
6. The `profiles` word means config profiles in this repo (`views/profiles.ts`, `runtime/src/profiles.ts`): never name a file `profiles*`.

## 8. Questions (defaults applied unless the lead says otherwise)
1. Name: `participants.*` (default) vs `people.*` — `profiles.*` is taken by config profiles.
2. Default name for the local person: `USER` only (default) or Tailscale's `user@host`? Host reveals the machine to every client.
3. `AvatarColor` needs 3 new hue tokens (`violet` plus two) in `packages/design/src/preset.ts` — red/amber are semantic today. Default: v1 uses cobalt/green/ink only until design agrees.
4. Accept peer avatars by default (pushed by a capability holder, never fetched) — default yes; or opt-in?
5. Settings › Profile as a Foldkit plugin module now (default) or wait for the island bridge for plugin modules?
6. `Membership.name` (per org) as a default-name source? Default: no, one source of truth = the participants plugin.

## Lead decisions 2026-11-26 13:00

All six defaults accepted: `participants.*` in `plugins/participants`; local default `$USER` only (no host); v1 palette
cobalt/green/ink until design adds hue tokens; peer avatars accepted (pushed by capability holders, never fetched);
Settings › Profile as a Foldkit plugin module now (migrates with plugin modules in plans/30 phase 2); `Membership.name`
is not a name source.
