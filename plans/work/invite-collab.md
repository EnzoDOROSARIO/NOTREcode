> Status (2026-11-27): **Landed with scope limits**. C1/C2/C5 (guest ceiling and login), C4/C6 (invites and sheet), C3/C7 (shared composer), individual browser proofs: zorlzuoq, rrvxpypk, vtroknnr, pkzsystt, mnmuyszo, mykmpovm. Relay invites and full federated composer are not landed.

# Plan: invite people into a thread, and co-edit by default (invite → join → both type)

User 2026-11-26: "start a session locally and then make it collaborative — share it / invite people … pick people, get a
link, they land in the thread with the right role: build it" and "co-editing … isn't that possible anytime we invite
someone? Why a special command?" Base `main@origin` 2571eadc (planner workspace `agent-p-invite`, read only).
Depends on serve-web chunks **B** (runtime wiring) and **D** (served login page): `.tmp/plans/serve-web.md`.

## 1. Goal and evidence (measured on 2571eadc)

1. No invite flow: `rg -l 'invites\.' plugins packages apps` → 0 files. Pieces exist: `members.invite` (org-level codes,
   no browser), `threads.share --with` (per-thread grant, also non-members), `web.login` (a session **as the minter**:
   `plugins/web-app/src/resolver.ts:65`), share-links (read-only page), federation capabilities (grantee did up front).
2. **Security hole a naive invite would open:** `Policy.decide` returns allow for everyone while no organization exists
   (`plugins/members/src/policy.ts:170`, `access.ts:176 exempt`), and members is off by default. A guest credential
   today would reach every thread. Exposure is server-wide only: `Authenticated.granted` is passed to the kernel as
   `CallerGrant` but never checked at the door (`packages/transport/src/server.ts:124 exposed`).
3. Drafts are not guarded per thread (`policy.ts` has 0 `drafts` ids; README "Per-draft permissions: none") and have no
   cursors (`draft-sync.ts`/`draft-body.ts`: 0 hits for awareness/cursor; README "presence and cursors: none built").
4. serve-web B/D not landed: `rg -l web-app packages/runtime/src` → 0, so no browser can redeem a session yet.

## 2. Design (decided here; questions in §8)

1. **One plugin `invites`** composes existing operations; it owns no policy. `invites.create { thread, role, target }`:
   `role` = `viewer` (rights `[read]`) | `member` (`[read, queue, steer]`, + `approve` only with `approve: true`).
   `target` = `person` (one browser, single use) | `anyone` (browser link, `maxUses` 1–50, default 10) |
   `installation` (someone running maocode: federation). Returns `{ invite, link, warnings }`.
2. **Guests are a reserved principal.** Every browser joiner is `guest:<inviteId>:<n>` (kind `human`), minted only by
   `web.guestLogin`. The invite grants `threads.share { with: 'guest:<inviteId>:*', rights }`. Members policy: a `guest:`
   subject is **always enforced** (with or without an organization), allowed only by a matching grant on the named
   thread, never a call without a thread (`threads.create`, unscoped lists are filtered). Scoping = members policy.
3. **Defense in depth at the door:** the guest session carries `ceiling = @guest` (new exposure group); the transport
   refuses any operation outside the ceiling as "not exposed" (same text as unexposed: no probing). The policy decides
   the thread, the ceiling decides the operation family; neither alone.
4. **Reaching the server.** The link origin is `plugins.builtin.web-app.config.publicUrl` (or `origin` input):
   1. same tailnet → `http://<host>.ts.net:<port>` (plain HTTP allowed for tailnet, serve-web decision 4);
   2. a stranger, server local-only → `tailscale funnel <port>` or `cloudflared tunnel --url http://127.0.0.1:<port>`
      gives an https URL; set it as `publicUrl`. Exposed to the internet: only `/web/login` (rate limited 20/min/address),
      the transport (credential required) and the static page; a guest is capped by `@guest` + its one-thread grant;
   3. relay (E2E, no public port) for browsers: **deferred chunk R** (device pairing with `expose: ['@guest']` binding
      the device did into the invite grant). No URL → `invites.create` fails with the three fixes as its hint.
5. **Installation target:** link `mao-invite:<owner url>#code=<code>&thread=<mao://…>`. Invitee runs `mao invites accept
   <link>` (or pastes it in their UI): `peers.ask` → owner's peer op `invites.claim { code, grantee }` (single use) →
   `threads.share { with: grantee }` + `capabilities.grant` (viewer: list, watch; member: + send) → returned invitation
   → `capabilities.accept`; the `mao://` thread appears in their list (federation remote rows). v1: chat + runs only;
   presence and drafts do not cross installations (follow-up, §8 q7).
6. **Owner sees and revokes.** `invites.list { thread }` → status pending/joined/revoked/expired, `joined:
   [{ participant, name, at }]` (from `web.guestSessions`), never a code or address. `invites.revoke { id, confirm: true }`
   → unshare the grant **first** (fail → stop, nothing else changes), then `web.guestRevoke` (sessions' `recheck` fails
   on their next call; members `watch-*` streams end via `members.changes`), then mark. `invites.audit` → events
   `created|joined|revoked|refused` (bounded: newest 1000 per thread). Spans `invite create|claim|revoke` (ids, counts).
7. **Authz of every new operation** (rule 1/11; each has a denial test):
   | Op | Exposure | Who |
   | --- | --- | --- |
   | `invites.create`, `invites.list`, `invites.revoke` | `@ui` | `manage` on the thread (`threads.access` as caller); with no org also `members.me.installationOwner`. Guests never. |
   | `invites.audit` | `@admin` | same check (addresses, user agents) |
   | `invites.accept` | `@ui` | the local participant; needs a did participant |
   | `invites.claim` | Internal + federation peer allowlist | holder of the single-use code |
   | `web.guestLogin`, `web.guestSessions`, `web.guestRevoke` | Internal (no group) | in-process callers only |
   | `drafts.open` (`queue`), `drafts.cursor` (`read`) | `@default`, `@guest` | members guard via thread / draft's thread |
   Members **off** → `invites.create` fails `members-off`, hint `mao plugins enable members` (fail closed: no grant, no
   credential minted). Credential mint fails after the grant → unshare, then fail (test).
8. **Co-editing by default.** The composer binds to the thread's composer draft (`drafts.open { thread, purpose:
   'composer' }`, get-or-create, unique per thread) once `presence.list` shows ≥ 2 distinct non-agent participants, and
   stays bound until the thread closes. Text is the drafts CRDT; carets are `drafts.cursor` (Yjs relative positions,
   bus-only, never stored) delivered as `Cursor` elements of `drafts.watch`. Whoever presses Send sends as themselves;
   the cleared field propagates to everyone. The draft panel (`draft-body.ts`) shows the same cursors. `mao drafts` stays
   the CLI channel. Setting `plugins.builtin.drafts.config.composer: 'auto' | 'off'` (default `auto`).

## 3. Chunks

| Chunk | Exec | After | Files (only these) |
| --- | --- | --- | --- |
| C1 door ceiling + `@guest` (own commit, rule 2) | flash-1 | — | `packages/transport/src/{authenticate,server,exposure}.ts`, `packages/transport/test/ceiling.test.ts` (new), `packages/runtime/src/exposure.ts`, `packages/runtime/test/guest-exposure.test.ts` (new) |
| C2 members guests + drafts family | flash-2 | — | `plugins/members/src/{policy,access,plugin}.ts`, `plugins/members/test/{policy.test.ts,guests.test.ts (new)}`, `plugins/members/README.md` |
| C3 drafts composer + cursors | flash-3 | — | `plugins/drafts/src/{contracts,store,plugin,settings}.ts`, `plugins/drafts/test/{composer.test.ts,cursors.test.ts}` (new), `plugins/drafts/README.md` |
| C5 web-app guest logins | flash-4 | serve-web E | `plugins/web-app/src/{contracts,store,plugin,resolver}.ts`, `plugins/web-app/test/guests.test.ts` (new), `plugins/web-app/README.md` |
| C4 invites plugin | flash-1 | C1 C2 C5, serve-web B | `plugins/invites/**` (new), `packages/runtime/src/{invites-builtin.ts (new),builtins.ts}`, `packages/runtime/package.json`, `pnpm-lock.yaml` (install only), `apps/cli/artifacts/invites-session.txt` |
| C4b installation target | flash-4 | C4 | `plugins/invites/src/federation.ts` (new), `plugins/invites/test/federation.test.ts` (new) |
| C6 invite UI island | flash-2 | C4 contracts | `apps/web/src/web/plugin-ui.ts`, `apps/web/src/web/views/{invite-body,invite-component}.ts` (new), `apps/web/test/invite.system.test.ts` (new) |
| C7 shared composer + cursors | flash-3 | C3 | `apps/web/src/web/views/{shared-composer,composer-cursors,draft-sync,draft-body}.ts`, `apps/web/test/composer-cursors.test.ts` (new) |
| C8 two-browser proof | flash-1 | all + serve-web D + lead hunks | `apps/web/test/invite-collab.system.test.ts` (new), `apps/web/artifacts/invite-*.png` |

### C1 — door ceiling and `@guest`
1. `authenticate.ts` `Authenticated`: add `readonly ceiling?: ReadonlySet<string>` ("the most this credential may call,
   whatever the server exposes; checked with the exposure on every call").
2. `exposure.ts`: export `notExposed`. `server.ts:124 exposed`: after `stillAuthenticated`, `ceiling !== undefined &&
   !ceiling.has(operationId)` → `Effect.fail(notExposed(operationId))`; `exposedContracts` (`:256`) filters by ceiling
   too. CallerGrant (`:148`) = `granted ∩ ceiling` when both set.
3. `runtime/src/exposure.ts`: `export const guestExposure = '@guest'` + group with exactly: `runtime.info`,
   `operations.contracts`, `threads.get`, `threads.list`, `threads.watch`, `threads.access`, `messages.list`,
   `messages.watch`, `messages.send`, `presence.list`, `presence.watch`, `presence.leave`, `participants.get`,
   `participants.resolve`, `participants.set`, `participants.avatar`, `artifacts.get`, `runs.get`, `runs.list`,
   `runs.watch`, `runs.timeline`, `runs.approve`, `runs.reject`, `agent.events`, `agent.run`, `agent.steer`,
   `agent.interrupt`, `agent.context`, `drafts.open`, `drafts.get`, `drafts.watch`, `drafts.update`, `drafts.cursor`,
   `ui.contributions`, `ui.module`, `docklayout.get`. Add `drafts.open`, `drafts.cursor` to the drafts block of
   `clientOperations`; `invites.create|list|revoke|accept` to `uiOperations`; `invites.audit` to `adminOperations`.
4. Tests first. `ceiling.test.ts` (copy the server setup of `transport.system.test.ts`/`fixtures.ts`): static tokens
   `owner` (no ceiling) and `guest` (ceiling `{threads.get}`), expose `[threads.get, threads.list]`: guest `threads.list`
   → `OperationDenied` "not exposed"; guest `threads.get` ok; owner both ok; guest Hello contracts list only
   `threads.get`. Red before step 2: guest `threads.list` succeeds. `guest-exposure.test.ts`: `exposureOf(['@guest'])`
   deep-equals the list above; ⊆ `exposureOf(['@default','@ui'])`; ∩ `adminOperations` = ∅; contains no `config.*`,
   `invites.*`, `threads.create`, `drafts.list`, `drafts.create`, `docklayout.set`, `web.*`.
5. Done: `pnpm exec vitest run packages/transport/test/ceiling.test.ts packages/runtime/test/guest-exposure.test.ts`
   green; `pnpm exec vitest run packages/transport` unchanged.

### C2 — members: guest principal and the drafts family
1. `policy.ts`: `const isGuest = (id: string) => id.startsWith('guest:')`; `grantMatches(grant, subject)` = equal, or
   grant matches `/^guest:[a-z0-9_]+:\*$/` and `subject.startsWith(grant.slice(0, -1))`. In `decide`, before `:170`: a
   guest with no thread → deny ("a guest acts only on the thread it was invited to; ask for a new invitation"); with a
   thread → allow iff a matching grant holds `right`, else deny. Use `grantMatches` at the existing grant check. Export
   both in `Policy`.
2. `access.ts:176 exempt`: a guest subject is never exempt. `Target` gains `draftId`; `targetOf` resolves it like
   `threadOfRun` through `kernel.invokeEncoded('drafts.get', { draftId })` as `lookup`, decoding only `{ draft: { thread:
   NullOr(String) } }` with a local Schema (no package dependency on drafts); cache in a `drafts` map; `DraftNotFound` or
   `ResolutionError` → missing; other errors → `unavailable` (fail closed). A draft with `thread: null` → no thread.
3. `defaultOperationRights` += `drafts.get|watch|cursor: read`, `drafts.update|open: queue`, `drafts.snapshot|remove:
   manage` (the whole family; `drafts.watch` then gets the revocation `watch-*` wrapper automatically, `:315`).
4. `plugin.ts` `threadsShare` impl (`:670`): a `with` containing `*` that is not `guest:<id>:*` → `MembersFailure
   invalid`, hint "only an invitation's guest pattern may end in *".
5. Tests first: `policy.test.ts` pure cases (no org: guest denied on ungranted thread, allowed `read` on granted,
   denied `queue` with viewer grant, denied `threads.create`; `guest:inv_a:*` matches `guest:inv_a:3` not
   `guest:inv_ab:1`; non-guest with no org still allowed). `guests.test.ts` (real threads + members + drafts plugins,
   harness.ts, no organization): guest `threads.list` returns only the granted thread; `messages.send` elsewhere →
   `OperationDenied`; `drafts.get` of the granted thread's draft ok, of an unlinked draft denied; `drafts.update` with a
   viewer grant denied; `threads.unshare` of the pattern ends the guest's open `messages.watch` and `drafts.watch`.
   Red before 1–3: the guest reads every thread.
6. Done: `pnpm exec vitest run plugins/members` green.

### C3 — drafts: composer draft and cursors
1. `contracts.ts`: `drafts.open { thread: NonEmptyString, purpose: Literal('composer') }` → `DraftDocument` (mutation,
   "opens, creating it once, the thread's shared composer draft"); `drafts.cursor { draftId, session: ≤64, anchor:
   NullOr(≤512), head: NullOr(≤512) }` → `Void`; `DraftEvent` += `Cursor { participant: { id, kind }, session, anchor,
   head, at }`; `drafts.watch` input += `session?` (its own cursors are not echoed). New failure reason `composer-off`.
2. `store.ts`: migration `ALTER TABLE draft_documents ADD COLUMN purpose TEXT` + `CREATE UNIQUE INDEX
   draft_documents_thread_purpose ON draft_documents(thread, purpose) WHERE purpose IS NOT NULL`; `openForThread` =
   `INSERT … ON CONFLICT DO NOTHING` then `SELECT`; `drafts.list` excludes `purpose IS NOT NULL`.
3. `plugin.ts`: cursor = publish on bus topic `drafts.cursors` (participant from `CurrentInvocation`, never input);
   `drafts.watch` merges that topic filtered by `draftId` and `session`. `settings.ts`: `composer: 'auto' | 'off'`.
   Add both ops to `exposeTools` (CLI `mao drafts open <thread>`, `mao drafts cursor`).
4. Tests first: open twice → same id; two concurrent opens → one row; other thread → other id; list hides it; `composer:
   'off'` → `composer-off`. Cursor: B's cursor reaches A's watch with B's participant, A's own session is not echoed,
   another draft's cursor is not delivered, `anchor` of 513 chars refused, nothing written to SQLite.
5. Done: `pnpm exec vitest run plugins/drafts` green.

### C5 — web-app guest logins (all three ops Internal)
1. Migration 003: `web_logins` += `participant_prefix TEXT, ceiling TEXT, max_uses INTEGER NOT NULL DEFAULT 1, uses
   INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER`; `web_sessions` += `ceiling TEXT`.
2. `consumeLogin`: one `UPDATE … SET uses = uses + 1, used_at = CASE WHEN uses + 1 >= max_uses THEN :at END … WHERE
   code_hash = :h AND used_at IS NULL AND revoked_at IS NULL AND expires_at > :at RETURNING …`; a prefixed login yields
   participant `{ id: prefix + ':' + uses, kind: 'human' }`; the session copies `ceiling`.
3. `web.guestLogin { prefix: /^guest:inv_[a-z0-9]{16}$/, ceiling: Literal('@guest'), maxUses 1..50, ttlSeconds
   300..604800, thread, origin? }` → `{ link: <origin>/?thread=<id>#login=<code>, expiresAt, warnings }` (origin rules
   of `web.login`). `web.guestSessions { prefix }` → `[{ participant, createdAt, lastSeenAt, revokedAt }]`.
   `web.guestRevoke { prefix }` → revokes its logins and sessions (`substr(json_extract(participant,'$.id'), 1,
   length(:p)) = :p`, never `LIKE`). Exposure: three `Internal` entries with the reason.
4. `resolver.ts`: option `ceilingOf?: (name: string) => ReadonlySet<string> | undefined`; a session with a ceiling and
   no answer → `Option.none()` (fail closed); else `Authenticated.ceiling`.
5. Tests first (`guests.test.ts`, sessions.test.ts setup): maxUses 2 → `…:1`, `…:2`, third refused; guestRevoke →
   both resolvers' `recheck` fail and the login is refused; a ceiling session without `ceilingOf` → none; a prefix that
   is a prefix of another (`…inv_a` vs `…inv_ab`) revokes only its own.
6. Done: `pnpm exec vitest run plugins/web-app` green.

### C4 — invites plugin (copy the shape of `plugins/presence` + `packages/runtime/src/drafts-builtin.ts`)
1. `contracts.ts`: `Invite { id: inv_+16 base32, thread, role, target, name|null, rights, createdBy, createdAt,
   expiresAt, maxUses, uses, revokedAt|null, joined }`, `InviteFailure` reasons `members-off|forbidden|not-found|
   expired|no-origin|storage|invalid` with hints. Ops per §2.1/§2.6; `invites.create` input `{ thread, role, target,
   name? ≤60, ttlSeconds? 300..604800 = 86400, maxUses? 1..50, approve?, origin? }`.
2. `store.ts`: tables `invites`, `invite_events` (migrate on first call; code stored SHA-256 only, installation target).
3. `plugin.ts`: the check of §2.7 (catch `ResolutionError` only → `members-off`); create = share → `web.guestLogin`
   (failure → `threads.unshare` then fail) → `participants.setFor` name when `person` (catch `ResolutionError` only →
   warning) → row + event + span. Built-in on by default, zero I/O at setup.
4. Tests first (`invites.test.ts`, real threads + members + web-app + participants plugins): create→redeem as guest→
   guest reads the thread, not another; list shows `joined` with the name; revoke → guest `recheck` fails and
   `threads.get` denied; denials: server-token `mac` with no org, a guest, a member without `manage` each →
   `forbidden`; members not loaded → `members-off` and no `web_logins` row; web-app failing → no grant left.
5. CLI recording `MAOCODE_SCREENSHOTS=1`-style session: `mao invites create <t> --role member --target person --name
   Bea`, `mao invites list <t>`, `mao invites revoke <id> --yes`.
6. Done: `pnpm exec vitest run plugins/invites packages/runtime/test/builtins.test.ts` green.

### C4b — installation target
`invites.claim` via `allowPeerOperations` (resource-free, like `plugins/discovery`), `invites.accept { link }` on the
invitee. Test with two installations (`plugins/federation/test` harness): accept → B `threads.list` has the `mao://` row,
B `messages.send` lands on A; replaying the code → `expired`; revoke → B's next send denied. Done: `pnpm exec vitest run
plugins/invites`.

### C6 — invite UI (Effect UI island in a slot item; no main.ts edit)
1. `plugin-ui.ts`: like `syncDraftKind`, `syncInviteItem(enabled.includes('invites'))` → `registry.registerSlotItem({
   slot: threadHeaderSlot, id: 'invites.invite', plugin: 'invites', body: () => import('./views/invite-body.ts') })`.
2. `invite-body.ts` hosts `invite-component.ts` with `islandMount` (copy `usage-body.ts`/`usage-component.ts`).
   Component: 44 px "Invite" button `[data-invite="open"]` → sheet (phone: full-width bottom sheet): role segmented
   `[data-invite-role]`, target `[data-invite-target]` (One person / Anyone with the link / Someone with maocode), name
   field (person only), Create `[data-invite="create"]` → link `[data-invite="link"]` + Copy (and `navigator.share`
   when present); rows `[data-invite-row=<id>]` with status, joined names, Revoke `[data-invite="revoke"]` (confirm).
   Errors show message + hint. No helper text. Tokens only (YumCSS `css()`).
3. `invite.system.test.ts` (dev session, `openSession`): create → link shown; revoke → row `revoked`; at 390 px no
   horizontal scroll, targets ≥ 44 px. Red: the button does not exist.

### C7 — shared composer and cursors
1. `draft-sync.ts` `bindDraft` options += `onText?: (value) => void` (after a remote apply) and `cursors?: { session,
   render: (cursors) => void }`: publish `drafts.cursor` on `selectionchange`/`input`/focus (latest only, ≤ 10/s),
   `anchor: null` on blur; fold `Cursor` events (drop after 30 s silence). `draft-body.ts` passes `cursors`.
2. `composer-cursors.ts`: pure `shouldShare(watchers, self)` (≥ 2 distinct participants, kind ≠ agent, not stale);
   `foldCursors(state, event, now)`; `caretPoint(field, index)` (mirror-div, built here); overlay renders
   `[data-cursor-participant=<id>]` caret + name label, colour from `participants.resolve`.
3. `shared-composer.ts` exports `sharedComposer({ updated })` → a `Mount.defineStream` that polls `presence.list` every
   `heartbeatMillis` until `shouldShare`, then `drafts.open` (catch `DraftsFailure`/`ResolutionError`/not-exposed only →
   stay local), seeds an empty draft with the field's text, `bindDraft` with `onText` → `updated({ value })`, sets
   `field.dataset.shared = 'on'`; on the form's `submit`, next frame, diffs the cleared field into the document.
4. Tests: `composer-cursors.test.ts` (shouldShare: alone / me in two tabs / me + agent / me + guest / stale guest;
   foldCursors expiry with explicit `now`). Browser proof is C8.

### C8 — two-browser proof `invite-collab.system.test.ts` (timeout 180 s: CLI build + two browsers)
Setup from serve-web D's served harness: home with `server.expose ["@default","@ui"]`, members, drafts, invites on,
`presence.heartbeatMillis: 1000`, `publicUrl` = the bound loopback URL, `MAOCODE_SCRIPTED_MODEL`. Owner context
(1280×800) signs in with `mao web login --json`, creates thread "pairing". Steps, each asserted: Invite → member,
person, "Bea" → link; guest context (390×844, touch) opens it → connected, `#login` gone, the thread open (or its only
row), list has exactly one row; owner chip shows `2 watching` with "Bea"; both `#message-draft[data-shared="on"]`; owner
types `hello ` → guest field contains it; guest types `world` → owner sees `hello world`; each sees the other's
`[data-cursor-participant]` label; guest sends → both fields empty, owner timeline shows the message by "Bea"; guest's
token (from localStorage) on a transport client: `threads.create`, `config.get`, `drafts.list` → `OperationDenied`;
owner revokes → guest page shows the sign-in page within 5 s. `pageErrors` empty; no horizontal scroll at 390.
Screenshots `apps/web/artifacts/invite-{desktop,phone}-0{1-invite,2-joined,3-typing,4-revoked}.png`. Red: run before
C6/C7 → fails at the Invite button, then at `data-shared`.

## 4. Lead hunks (files executors must not edit)
1. H1 `apps/web/src/web/views/thread-view.ts`: top level `const SharedComposer = sharedComposer({ updated:
   Message.UpdatedDraft })`; in `composerView` textarea attrs after `h.Value(model.draft)` (`:860`):
   `...(model.threadId === '' ? [] : [h.OnMount(SharedComposer({ threadId: model.threadId }))])`; after the textarea:
   `model.threadId === '' ? null : h.div([h.DataAttribute('part', 'composer-cursors'), h.AriaHidden(true)], [])`.
   C7 applies it in its own workspace to test; the lead re-applies it over the other session's edits.
2. H2 serve-web D's `entry.ts`: `history.replaceState(null, '', '/' + location.search)` (keep `?thread=`).
3. H3 `apps/web/src/web/main.ts:1392`: `threadPanelRequest: landingThread()` with `landingThread` reading `?thread=` once
   → `{ threadId, title: '', newTab: false, panel: '' }` or `null`. If skipped, C8 clicks the only row.
4. H4 serve-web B's `web-mount.ts`/`server.ts` web-credential path: pass `ceilingOf: name => name === guestExposure ?
   new Set(exposureOf([guestExposure])) : undefined`; keep `ceiling` on the returned `Authenticated`.

## 5. Do not touch
The other session's edits (`apps/web/src/web/{main,errors,thread-panel}.ts`, `views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`); serve-web's files
(`entry.ts`, `login/*`, `viewer.ts`, `thread-list*.ts`, `runtime/src/{web-mount,web-builtin,server,profiles}.ts`,
`apps/cli/src/commands/serve.ts`); other chunks' files; `plans/`, root docs, `tooling/*/caps.json`.

## 6. Done criteria (lead, once)
`pnpm exec vitest run packages/transport plugins/members plugins/drafts plugins/web-app plugins/invites
apps/web/test/composer-cursors.test.ts` → all green; `pnpm exec vitest run apps/web/test/invite-collab.system.test.ts
apps/web/test/invite.system.test.ts apps/web/test/drafts.system.test.ts apps/web/test/presence.system.test.ts` → green;
`node --run typecheck`, `node --run lint`, `node --run fmt:check` → 0 errors. plans/17 rows for chunk R and federated
presence/drafts.

## 7. Traps
1. `node --run`, not `pnpm run`; args after `--`. 2 s default timeout: set longer ones per test with the reason; rerun a
   timeout alone before calling it red (loaded machine).
2. `@guest` must not grow silently: the shell may call an op missing from it (`pageErrors`/"not exposed" in C8). Add a
   **read-only** id only, with a comment naming the caller, in C1's file and test; never a write without the lead.
3. Rule 4: catch `ResolutionError` / the expected tag only; never `orElseSucceed` around a policy or credential read.
4. `guest:` ids: never accept one from input except the invite pattern; `LIKE` would treat `_` as a wildcard.
5. Members guards cache 1 s (`cacheMillis`); a test after `threads.share` calls through the same process (bus notice).
6. `h.Value(model.draft)` rewrites the field each render: the Mount must emit `UpdatedDraft` after every remote apply.
7. `apps/web/dist` is stale-prone; C8 builds through the serve-web harness, never a developer copy.

## 8. Questions (plan defaults in brackets)
1. Turn the `members` and `drafts` built-ins on by default (both cost nothing until first used)? [ask; until then the
   Invite sheet shows the `mao plugins enable members drafts` hint]
2. May member guests start agent turns (your tokens, your budget)? [yes; approvals stay yours unless "can approve"]
3. "Anyone" = live multi-use viewer login (presence, names) capped at 10; share-links stays the account-free static
   page? [yes]
4. Owner/admin not invitable by link? [not offered]   5. Invite TTL 24 h default, 7 d max? [yes]
6. Local-only reach in v1 = tailnet URL or a tunnel URL as `publicUrl`; relay browser invites later (chunk R)? [yes]
7. Federated invitees get chat + runs now, presence and co-editing in a follow-up? [yes]

## Lead decisions 2026-11-26 14:25

All seven plan defaults accepted: members and drafts built-ins on by default; member guests may start agent turns
(approvals stay the owner's unless "can approve" is ticked); "anyone with the link" is a live viewer sign-in capped at 10
uses, share-links stays the static page; links never grant owner/admin; invites last 24 h by default, 7 days max;
local-only servers use a tailnet or tunnel URL in v1, relay browser invites later (chunk R); federated invitees get chat
and runs now, presence and co-editing later.
