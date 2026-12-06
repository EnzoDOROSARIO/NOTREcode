# Solo and team: one product that excels alone and together, switched by profile

Owner, 2026-12-06: "does maocode feel multiplayer-first AND solo-first? it must excel at both through different
config/profile/plugins." The blind three-seat review scored this 6 / 7 / 6: multiplayer depth is real (participants,
delegation chains, presence, co-typed composers, comments, teams, steer leases), but solo pays a multiplayer tax and the
switch between the two is config editing. Multiplayer features themselves: [multiplayer](multiplayer.md) and
[plans/04](../04-federation-multiplayer.md); this plan is the profile layer over them. Ranked order:
[composability §5](composability.md#5-ranked-build-order-top-10-2026-12-06).

## 1. Review claims, verified (main `vsqqklou`, 2026-12-06)

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 1 | Multiplayer plugins are on by default: members, invites, web-auth, drafts, collab, comments (Opus, Flash) | ✓ | `packages/runtime/src/members-builtin.ts:19`, `invites-builtin.ts:17`, `web-auth-builtin.ts:22`, `drafts-builtin.ts:18`, `collab-builtin.ts:63,76`, `plugins/comments/src/builtin.ts:13` |
| 2 | Members argue zero solo cost until `orgs.create`; nobody measured it (Flash) | ✓ | `members-builtin.ts:10-11` states it; no bench or test measures it |
| 3 | The web composer polls presence for a second person even alone (Sol) | ✓ | `apps/web/src/web/views/composer-presence.ts:36-48` `waitForCompany` loops on `readPresence` at the heartbeat cadence (min 500 ms) for as long as the composer is mounted; Yjs loads only once company arrives (:112) |
| 4 | Presets name plugins only; `daily` equals `essentials` (Opus) | ✓ | `plugins/plugin-manager/src/preset-document.ts:9,66-100`: `coding = [{ id: 'agent-loop' }]`, so both are `agent-loop` alone |
| 5 | The `team` preset switches on agent loop, threads, runs and inbox, nothing about sharing (Sol) | ✓ | `preset-document.ts:11,80-84` |
| 6 | `minimal` user profile says "defaults only" while multiplayer plugins are default-on (Flash) | ✓ | `packages/runtime/src/user-profiles.ts:76-80` |
| 7 | Profiles cannot own an enabled-plugin set (Flash) | ✗ partly | a profile's `config` can switch built-ins (`user-profiles.ts:22` writes `plugins.builtin.<id>.enabled`) and `packs` turn plugins on (`plugins/config/src/profile-contracts.ts:164-165`); what is missing is a declared "off" set and a per-profile installed set |
| 8 | No first-class solo/team switch or indicator (Flash) | ✓ | switching is `profiles.use` / config; no shell indicator |
| 9 | TUI drafts die with the process; federation thread routes omit draft sync (Sol) | ✓ | `apps/tui/src/app/draft-history.ts:3-8`; `plugins/federation/src/remote-thread-contracts.ts` (no draft route) — multiplayer.md scope, listed here for the team profile's gaps |
| 10 | Offline web shows a reconnect notice (Sol) | ✓ | `apps/web/public/sw.js:30-35`; solo offline web is [31-deferred](../31-deferred.md) material, not this plan |

## 2. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| M1  | **A true `solo` profile** replaces `minimal` as the default: one person, one installation, no auth chrome. Multiplayer plugins (members, invites, web-auth, collab, presence, drafts sync, comments, agent-mail, relay) are off in it; their surfaces show nothing (golden rule 1 already proves each can be off). | `PREFERRED` |
| M2  | **Lazy-on at the first share.** "Share", "Invite", "Pair a device" and "Join a team" stay visible in solo as page commands owned by a small always-on `sharing-entry` contribution (no multiplayer module loads); the first press previews which plugins switch on, then switches them through the existing generation reload (make-before-break) and continues the action. Nothing loads until then. | `PREFERRED` |
| M3  | **A `team` profile**: the multiplayer plugins on, web-auth required on non-loopback, presence and comments on, notification rules for mentions, and the round 38 permission defaults (sharer keeps full access, approvals per role). It replaces today's `team` preset, which only adds threads, runs and inbox. | `PREFERRED` |
| M4  | **Profiles own plugin sets.** A profile declares `plugins: { on: [...], off: [...] }` beside `packs`; the effective set is defaults → installation → profile → project, as settings are. `profiles.diff` shows the set (portability R4). | `PREFERRED` |
| M5  | **One switch with an indicator.** The rail foot shows `Solo` or the team's name; pressing it opens a menu (switch profile, invite, the team switcher of VISION 6.27); `mao profiles use solo\|team`, the palette and the TUI status bar show the same. Switching keeps thread ids, run pins and accounts. | `PREFERRED` |
| M6  | **Measured zero solo cost.** Solo must equal or beat today's numbers on every row of [composability §3](composability.md#3-performance-gates-todays-numbers-are-the-floor), and a solo boot loads no module of a multiplayer plugin (boot-closure test), opens no socket a multiplayer plugin owns and runs no presence poll. | `DECIDED` (owner: "measured") |
| M7  | **Presence poll only when shared.** The composer gate reads the thread's share state first and subscribes to presence events only for a thread shared with someone; solo never polls (Sol's #3). | `PREFERRED` |
| M8  | `daily` preset: either give it the tools, workspace and model setup it describes or delete it (pre-release rule: no duplicate of `essentials`). | `PREFERRED`, recommended: delete |
| M9  | Per-client profile selection (a phone on the team profile while the laptop stays solo) | `CANDIDATE`: needs a client-scoped config layer nobody has designed |
| M10 | Offline-first web for solo (service worker serving the app shell and the last threads) | `DEFERRED` ([31](../31-deferred.md)) |

## 3. Performance gates

1. Solo boot: cold start, `--help`, `threads list` RSS and the web entry/initial gzip must be ≤ today's full numbers
   (composability §3) and are expected lower; the before/after goes in M1's change description.
2. Zero cost: `packages/runtime/test/solo-boot-closure.test.ts` lists the evaluated modules of a solo boot and fails on any
   module under `plugins/{members,invites,web-auth,collab,presence,drafts,comments,agent-mail,relay}`.
3. The first share (M2) is measured: click → plugins live → share dialog open, floor recorded by M2's slice; the target is
   under the 500 ms generation budget in plans/03.

## 4. Slices (failing-first)

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| M7 | Presence gate reads share state | `apps/web/test/composer-presence.test.ts`: an unshared thread makes 0 `presence.read` calls over a TestClock minute (today: one per heartbeat) | — | open |
| M4 | `plugins.on/off` in `UserProfileFile` | `packages/runtime/test/user-profiles.test.ts`: decode, merge order, an `off` beating a pack's `on` | — | open |
| M1 | `solo` profile as default, `minimal` deleted | the solo boot-closure test (gate 2) | M4 | open |
| M2 | `sharing-entry` and lazy switch-on | `apps/web/test/first-share.system.test.ts` (cachyos): solo → press Share → preview names the plugins → apply → share dialog, one generation | M1 | open |
| M3 | `team` profile, `team` preset removed | `packages/runtime/test/user-profiles.test.ts`: team resolves the multiplayer set and web-auth on | M4 | open |
| M5 | Indicator and switch on web, TUI, CLI | a web scene (desktop and phone) and `apps/cli/test/profiles-use.test.ts` | M1, M3 | open |
| M8 | `daily` preset removed | `plugins/plugin-manager/test/presets.test.ts` | — | open |

Resume here: nothing built; M7, M4 and M8 are independent and can start now.

## Owner decisions (2026-12-06)

| #   | Decision                                                                                                                                                                                          | Status    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| M1  | Keep the name `minimal` (more explicit than `solo`): `minimal` becomes the true solo default described in M1 (multiplayer plugins off, switched on at the first share/invite/pair). No `solo` id. | `DECIDED` |
| M8  | Delete the `daily` preset (duplicate of `essentials`).                                                                                                                                            | `DECIDED` |
