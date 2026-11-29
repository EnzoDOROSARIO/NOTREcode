> Status (2026-11-27): **Landed with scope limits**. A1/A2 (roster and feed), B/C (trailers and resolve), D–F (runtime and panels): lmslwzkx, twtqmsrs, yylsrqsn, uozuvwlo, qksosmxr, tmxqrwnr; shell-origin trailers deferred.

# Team space: see, steer and comment on teammates' threads on the same repo (plan, 2026-11-26)

Base `main@origin` (`e769c52a` when planned). Planner workspace: `/Users/astahmer/dev/maocode-threads/agent-p-team-space`.

## 1. Goal and measured evidence

Goal: Amp-style multiplayer for installations working on the same repo, without a central server. Teammates see
each other's team-visible threads and runs live, comment on them, and steer them when the owner allows it. Every
landed commit links back to its thread. All of it works from the CLI, TUI, MCP and web.

What main already has (measured in the planner workspace):
1. Per-thread sharing over federation works. `capabilities.grant` signs a grant for one grantee DID.
   `peers.discover` and `peers.offers` pull every grant a peer holds. `threads.list` merges held remote threads
   (`plugins/federation/src/plugin.ts:833`). The `peers.thread.read|watch|act|approve` operations route runs,
   steering and approvals (`remote-thread-contracts.ts`). The members test proves a peer's role on the host still
   gates `messages.send` (`plugins/members/test/federation.test.ts`).
2. The merge skips filtered lists: `if (… || input.project !== undefined) return output` (`federation/src/plugin.ts:838`).
   A project-filtered sidebar never shows teammates' threads.
3. No repo identity exists. `rg -i "normali[sz]e.*remote|git remote get-url"` over plugins, packages and apps finds 0
   hits. `threads.project` is a local path (`threads/src/contracts.ts:32`).
4. No commit links exist. `rg -i "trailer|Maocode-Thread"` finds 0 hits. jj 0.46 is installed, with
   `templates.commit_trailers = ''` (from `jj config list --include-defaults templates`). Commits come from
   `workspaces.snapshot` (`workspace-jj/src/workspaces.ts:663`, `git.ts:321`) and from `workspaces.integrate`
   (`workspaces.ts:724`, which fills only empty descriptions).
5. No comment concept exists outside `reviews.comment` and `backlog.comment`. Member rights are
   `read|queue|steer|approve|manage` (`members/src/contracts.ts:10`).
6. Amp is missing from `COMPARISON.md` and `plans/15-inspiration.md`. The watchtower mentions it only inside emdash's
   row (`watchtower/src/catalog.ts:117`). The lead adds it to both (see §8).

## 2. Amp's model (sources)

1. A workspace is a team account, and a user belongs to at most one. Threads in workspace projects are shared with
   the workspace by default; personal threads are private by default
   ([workspaces](https://ampcode.com/docs/collaborate/workspaces),
   [visibility controls](https://ampcode.com/docs/enterprise/workspace-thread-visibility-controls)).
2. There are four visibility levels: `private`, `group` (Enterprise), `workspace` and `unlisted` (anyone with the
   URL). Public threads were removed ([prompting](https://ampcode.com/docs/prompting),
   [end of public threads](https://ampcode.com/news/end-of-public-threads)). The Activity feed lists every thread the
   user can see, filtered by author and project, with the filters in the URL ([threads](https://ampcode.com/docs/threads)).
3. Multiplayer is a per-thread opt-in that lasts 7 days (TTL from 5 min to 7 days, renewable). Teammates prompt in the
   owner's thread, on an orb or a shared runner only, and the owner pays. The agent refuses account and secret changes
   in a multiplayer thread, and the owner can turn off MCP servers for multiplayer threads
   ([multiplayer](https://ampcode.com/docs/collaborate/multiplayer)).
4. In Spaces, comments are not read by the agent unless they @mention it ([spaces](https://ampcode.com/docs/spaces)).
5. Every commit the agent makes through its shell carries `Amp-Thread-ID: <thread-url>`. The trailer is the only link
   from a pushed commit to its thread. It is on by default and turned off with
   `amp.git.commit.ampThread.enabled` / `AMP_DISABLE_AMP_THREAD_TRAILER=1`
   ([settings](https://ampcode.com/docs/cli/settings), [github](https://ampcode.com/docs/github)).

## 3. Gap table

| Capability | Amp | maocode main | This plan |
| --- | --- | --- | --- |
| Team container | central workspace account | orgs and members per installation; peer grants per thread | `team.*`: a peer roster keyed by the repo remote (A1) |
| Discover teammates on the same repo | automatic (project = repo) | none; invite per thread | invite code → join; the roster names the repo key (A1) |
| Visibility levels | private / group / workspace / unlisted | members `shared\|private`; share links (read-only, public) | `private\|team\|steerable` per project and per thread, default private (A2) |
| Activity feed of teammates | `/feed`, filters in the URL | `threads.list` merges held threads, but not when filtered by project | `team.feed` over all channels (A2, E, F) |
| Live view of a teammate's run | yes | `peers.thread.watch` | reused; the feed polls, the thread view streams |
| Prompt or steer a teammate's thread | multiplayer (7-day TTL) | `messages.send` plus `peers.thread.act` through a grant | the `steerable` level issues those grants (A2) |
| Comments the agent does not read | Spaces | none | `team.comment` and `team.comments`, routed to the host (A2) |
| Commit → thread link | `Amp-Thread-ID` trailer | none | `Maocode-Thread: mao://…` trailer (B, C) |
| Resolve a commit or link | open the URL | none | `mao thread-of <commit>` and `mao open <link>` (C) |
| Central server needed | yes | no | no; a `mao serve` on a tailnet is just one more peer |

## 4. Design (DECIDED in this plan unless listed in §9)

1. **Team = signed peer roster, no central server.** A new plugin, `plugins/team` (`@maocode/team`, built-in, off by
   default). The creator's installation owns the roster and signs it with the installation key:
   `TeamRoster {team: mao://<ownerKey>/team/<uuid>, name, repoKey, version, members: [{installation: Did, url: HostUrl,
   participant, name, joinedAt}], issuedAt}`. Members store and verify a copy. Only the owner edits it in v1.
   Why: this reuses federation identity, signing, revocation and allowlists. Tailscale gives the URLs. A shared
   `mao serve` is just a member that is always online. A relay adds nothing until NAT gets in the way.
2. **Repo key.** `repoKey(url)` is a pure function: strip `user@`, `.git` and the trailing `/`; turn scp-style into
   `host/path`; lowercase the host, and the path too on github.com, gitlab.com and bitbucket.org. So
   `git@github.com:Astahmer/dshfiles.git`, `https://github.com/astahmer/dshfiles` and
   `ssh://git@github.com/astahmer/dshfiles.git` all give `github.com/astahmer/dshfiles`. The remote is `origin`, else
   `upstream`, else the first one. It is read with `jj git remote list`, falling back to `git remote -v`. A project
   with no remote cannot join a team (`TeamFailure reason 'no-remote'` with a hint).
3. **Join.** `team.invite` mints a single-use code (stored hashed, TTL defaults to 7 days) that the owner pastes in
   chat. `team.join {url, code}` calls `peers.ask(url, 'team.peer.join', {code, url: ownUrl, participant, name})`.
   The request is signed by the joiner's installation. The owner adds the member, bumps the version and answers with
   the signed roster. Other members get the new roster through `team.peer.roster` the next time they call `team.feed`.
4. **Visibility.** Rows in `team_visibility(scope 'project'|'thread', key, level)`. A thread's level is its own row,
   else its project's row, else `private`. Granted operations per level:
   1. `team`: `messages.list`, `messages.watch`, `team.comment`, `team.comments`.
   2. `steerable`: the `team` set plus `messages.send` (which `peers.thread.act` rides on).
   3. Neither level grants `peers.thread.approve`. Approving stays the owner's.
5. **Grants are reconciled, never hand-issued.** `reconcile(team)` compares wanted grants (each team-visible thread
   × each roster member except self) with the rows in `team_grants(team, thread, grantee, level, capabilityId,
   expiresAt)`. It grants what is missing (TTL setting `team.grantTtlDays`, default 30), revokes what is no longer
   wanted (member removed, level lowered), and renews grants with less than 7 days left. It runs after
   `team.visibility`, `team.remove` and `team.join` (owner side), and lazily inside `team.peer.feed`.
6. **Feed.** `team.feed {team?}` (query): for each member, `peers.ask(url, 'team.peer.feed', {team})`. The host
   checks that the caller's installation DID is in the roster. It answers rows `{thread: ResourceId, title, project
   repoKey, owner name, level, updatedAt, run: {id, status} | null}` plus the caller's signed invitations, which the
   caller accepts with `capabilities.accept`. An unreachable member gives an entry `{member, problem, hint}`, never a
   silently empty list. Live updates: the web panel polls `team.feed` every `team.feedPollSeconds` (default 15), the
   same way the Clients panel does. The open thread streams through the existing `messages.watch` /
   `peers.thread.watch`.
7. **Comments.** `team.comment {thread, text, seq?}` and `team.comments {thread}` live in the host's own
   `team_comments` table and travel through `peers.call` (allowlisted with `resourceKind: 'thread'`,
   `resourceField: 'thread'`). They never become thread messages, so the agent never reads them, as in Amp.
8. **Commit links.** Trailer `Maocode-Thread: mao://<ownerKey>/thread/<id>`. The owner-keyed id survives a thread move
   (host records resolve it). When `team.linkBaseUrl` is set (a served UI on the tailnet), a second trailer
   `Maocode-Thread-URL: <base>/threads/<encoded id>` is added. They are stamped through a new optional `trailers`
   input on `workspaces.snapshot` and `workspaces.integrate`. The team plugin fills it with a `prepare` contribution
   for projects whose repo key belongs to a team; elsewhere the setting `team.commitTrailers` (`auto|always|never`,
   default `auto`) decides. Stamping is idempotent: an existing line with the same key is replaced.
   `team.resolve {ref}` takes a commit (`mao thread-of <commit>`) or a `mao://` / `http(s)` link (`mao open <link>`).
   It reads the description with `jj log -r <ref> --no-graph -T description` (falling back to `git log -1
   --format=%B`), parses the trailer and answers `{thread, access: 'local'|'held'|'none', title|null, hint}`.
9. **Channels.** One `exposeTools` declaration covers agent tools, MCP, `mao team create|invite|join|list|leave|remove|
   visibility|feed|comment|comments`, `mao thread-of <commit>` and `mao open <link>` (CLI path and aliases in
   `CliNaming`), and the palette. Web: the `team.feed` panel (plugin `ui/team-panel.js`), which needs no edit to
   `main.ts`. TUI: a `/team` slash command opening a picker of feed rows.

## 5. Security model (plans/08; executor rules 1, 2, 3, 11)

1. Keys: installation Ed25519 keys (federation `identity.ts`). The roster, grants and revocations are owner-signed.
   Peer requests are signed by the caller's installation, so a forged member fails verification.
2. Authz per operation (the denial test is in brackets):
   1. `team.create|invite|remove|visibility`: a local human on this installation, refused when called through
      `FederatedRequest` [a peer participant calling `team.visibility` is refused].
   2. `team.peer.join`: valid unexpired code, single use [a reused code is refused, and so is an expired one].
   3. `team.peer.feed|roster`: the caller DID is in the roster [a non-member installation gets `forbidden`].
   4. `team.peer.feed` never returns `private` threads [a private thread in the same project is absent].
   5. `team.comment` and `messages.send` go through the capability [after `team.remove`, the old grant is refused on
      `messages.list`].
3. Exposure: every `team.*` operation starts in `@admin` (rule 11: it reveals teammates, their URLs and their thread
   titles). `team.peer.*` is in no group; only the federation allowlist reaches it. The exposure change is its own
   commit, with a test that pins the group.
4. What leaks, written in the README:
   1. The roster: member names, DIDs and URLs, to every member.
   2. Titles, status and run state of team-visible threads, to members.
   3. Transcripts go only to grant holders, after federation redaction (on by default).
   4. Trailers: the owner key and the thread id go into git history that may be pushed publicly. They name the thread,
      not its content.
   5. Revocation cannot erase what a member already copied.
   6. A steerer's prompt runs with the owner's tools and credentials, as in Amp. The owner's members guards and
      approval policy still decide.

## 6. Chunks and steps

Executors: read `.agents/skills/plan-and-delegate/references/executor-brief.md`, create the workspace with
`node tooling/agent-workspace/main.ts <name>`, then run `pnpm install --offline --frozen-lockfile`.
**Order:** A1 ∥ B → A2 ∥ C → D ∥ E ∥ F. A1 and A2 are one executor in sequence, because both edit `plugins/team/src/plugin.ts`.

### A1 — plugin scaffold, repo key, roster, invite and join (executor-1)
Files: new `plugins/team/{package.json,README.md,src/{contracts,repo-key,store,roster,plugin,index}.ts,test/{package.json,repo-key.test.ts,roster.test.ts}}`.
Template: copy the layout of `plugins/discovery` (signing at `src/plugin.ts:195`, a resource-free peer operation at
`:297`) and the migrations of `plugins/participants/src/store.ts`.
1. `repo-key.ts`: `repoKey(url): string | undefined` and `pickRemote(remotes)`. Test table: the 3 equal forms from
   §4.2; `file:///x` gives `undefined`; `https://gitea.local/A/B` keeps the path case.
   Check: `pnpm exec vitest run plugins/team/test/repo-key.test.ts` → pass.
2. `contracts.ts`: `TeamFailure` (`Schema.TaggedError`, reasons `storage|not-found|forbidden|no-remote|expired|
   invalid|unreachable`, `hint` required), `TeamRoster`, `SignedRoster`, and the operations `team.create {project,
   name?}`, `team.invite {team, ttlMs?}`, `team.join {url, code}`, `team.list {}`, `team.leave {team}`,
   `team.remove {team, member, confirm: true}` (destructive: `confirm` is a literal `true` with no default),
   `team.peer.join` and `team.peer.roster`. Write operations say "Runs only when the user asked."
3. `store.ts`: tables `teams`, `team_members`, `team_invites(code_hash, team, expires_at, used_at)`, created by the
   first call.
4. `roster.ts`: sign and verify through `KeyIdentities` and `LocalInstallation`; reading the repo remote uses
   `ChildProcess` from `effect/process` (no `node:*`).
5. `plugin.ts`: impls, `allowPeerOperations({name:'team', entries:[{operation:'team.peer.join'},{operation:'team.peer.roster'}]})`,
   and `exposeTools` (entries plus `cli.path`, e.g. `['team','create']`).
6. `roster.test.ts`, written failing first with the impl stubbed to `Effect.die`: a real two-installation proof using
   `startInstallation` from `@maocode/federation/node` (template: `plugins/members/test/federation.test.ts`, use
   `it.live` with a 30 s timeout and the reason in a comment). Setup: `a` runs `git init` with remote
   `git@github.com:acme/app.git` in a temp dir, then `team.create`. `b` runs `team.join(a.url, code)`. Asserts: both
   rosters list 2 members and verify; reusing the code gives `forbidden`; installation `c` calling `team.peer.roster`
   gives `forbidden`; a peer participant calling `team.invite` on `a` is refused; `team.remove {confirm:true}` drops
   `b` and bumps the version.
   Check: `pnpm exec vitest run plugins/team/test` → all pass.

### A2 — visibility, grant reconcile, feed and comments (executor-1, after A1)
Files: `plugins/team/src/{contracts,store,plugin}.ts`, new `src/{visibility,grants,feed,comments}.ts`,
`test/{visibility.test.ts,feed.test.ts}`.
1. Operations: `team.visibility {project?|thread?, level}` (exactly one of the two), `team.feed {team?}`,
   `team.comment`, `team.comments`, `team.peer.feed`. Allowlist `team.comment` and `team.comments` with
   `resourceKind:'thread', resourceField:'thread'`.
2. `grants.ts reconcile` as in §4.5, through `capabilitiesGrant` and `capabilitiesRevoke` (kernel invoke, never
   imported directly). A failed revoke read fails closed: report the problem and keep the grant row.
3. `visibility.test.ts` (pure, in-memory): the precedence thread > project > private; the operation set per level
   never contains `peers.thread.approve`.
4. `feed.test.ts` (two installations, failing first). `a` has 3 threads in the project: private, `team` and
   `steerable`. Asserts:
   1. `b`'s `team.feed` lists exactly the 2 visible ones, with titles and `run: null`.
   2. `b`'s `messages.list` on the team thread succeeds; `messages.send` on it is refused; `messages.send` on the
      steerable one lands on `a`.
   3. `b`'s `team.comment` shows up in `a`'s `team.comments` and not in `a`'s `messages.list`.
   4. After `team.visibility level:'private'`, `b`'s `messages.list` is refused. After `team.remove b`, the steerable
      thread is refused too.
   5. With `a` stopped, `b`'s `team.feed` has an entry with `problem` and `hint`.
   Before the fix: run it against A1 to show it failing on the missing `team.feed`.
   Check: `pnpm exec vitest run plugins/team/test` → all pass.

### B — trailers input on workspace snapshot and integrate (executor-2, parallel with A1)
Files: `plugins/workspace-jj/src/{contracts,workspaces,git}.ts`, new `src/trailers.ts`, `test/trailers.test.ts`,
and a case added to `test/workspaces.system.test.ts`.
1. `trailers.ts`: `withTrailers({message, trailers})`. It appends a blank line plus `Key: value` lines and replaces
   an existing key. It is idempotent: test that applying it twice gives the same text.
2. `contracts.ts`: optional `trailers: Schema.Record(TrailerKey, NonEmptyString)` on the inputs of
   `workspacesSnapshot` (`:355`) and `workspacesIntegrate` (`:382`), where
   `TrailerKey = /^[A-Za-z][A-Za-z0-9-]{0,63}$/`. Without the field, behavior is unchanged (rule: opt-in).
3. `workspaces.ts:663` (snapshot) applies `withTrailers` to the message for both jj and git. `:724` (integrate, jj)
   rewrites the description of each pending non-empty revision whose description lacks the trailer (`jj describe -r
   <id> -m <withTrailers(desc)>`), after the empty-description fill. Git integrate is deferred (§9.3).
4. System test, failing first: snapshot and integrate with `trailers:{'Maocode-Thread':'mao://k/thread/t'}`, then
   `jj log -r <base> -T description` contains the line exactly once, even after integrating twice.
   Check: `pnpm exec vitest run plugins/workspace-jj/test/trailers.test.ts plugins/workspace-jj/test/workspaces.system.test.ts` → pass.

### C — commit links and resolve (executor-2, after A1 and B land)
Files: new `plugins/team/src/commit-links.ts` and `test/commit-links.test.ts`. It exports `commitLinkContributions`;
the lead adds the single wiring line to `plugin.ts`.
1. `prepare` on `workspacesSnapshot` and `workspacesIntegrate`: load the thread's project and resolve its repo key.
   If `team.commitTrailers` says yes, add the trailers from §4.8. When workspace-jj is not loaded, nothing happens
   (`whenLoaded`).
2. `team.resolve {ref, project?}` with CLI `path:['thread-of']`, `aliases:[['open']]`, positional `ref`. Test, failing
   first: a commit described with the trailer resolves to `access:'local'` on `a`, and to `'held'` on `b` after the
   feed. An unknown commit gives `not-found` with a hint. A malformed trailer value gives `invalid`.

### D — runtime registration and exposure (lead or executor-3, after A2; two commits)
1. `packages/runtime/src/team-builtin.ts` (copy `share-links-builtin.ts`, with `enabledByDefault:false`), listed in
   `builtins.ts:458`.
2. A separate commit, `feat(runtime)!: expose team operations to @admin`, adds the `team.*` ids (without
   `team.peer.*`) to `adminOperations` in `exposure.ts`, plus a pin test next to `guest-exposure.test.ts`: the
   `team.*` ids are in `@admin` and absent from `@default`, `@ui` and guest.

### E — web panel (executor-3, after D)
Files: `plugins/team/ui/team-panel.js`, `plugins/team/src/ui.ts` (the `contributeUi` entries, like
`server-clients/src/plugin.ts`), `test/ui.test.ts` (template `plugins/server-clients/test/ui.test.ts`).
1. The panel `team.feed`, with `multiple: true`. Rows show the owner avatar, title, level badge and run status. A tap
   opens the thread in a new panel; the comment box under a row calls `team.comment`. Phone at 390 px: one column and
   44 px rows. A problem entry shows its hint.
2. The test opens two instances and changes one instance's filter (author) without touching the other (AGENTS rule
   7). Screenshots: desktop and phone, `MAOCODE_SCREENSHOTS=1`, saved to `plugins/team/artifacts/`.

### F — TUI `/team` (executor-4, after D)
Files: `apps/tui/src/app/{slash,model,update,commands}.ts`, following the `inbox` pattern (`slash.ts:56`,
`update.ts:278`, `update.ts:519`), plus a new `apps/tui/test/team.test.ts`. `/team` shows only when `team.feed` is
available; it opens a picker, and Enter opens the remote thread. The test drives the update loop against a kernel
with the team plugin.

## 7. Do not touch

1. The other session's edits: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
   `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md` and
   `.agents/skills/real-model-ui-qa`.
2. `plugins/federation/**` and `plugins/members/**`: the team plugin only calls their operations. If a seam is
   missing, stop and report it.
3. Lead-owned: `COMPARISON.md`, `plans/*`, `docs/catalog/*`, `verification/features/caps.json` and
   `plugins/team/src/plugin.ts` wiring lines in chunks C and E.

## 8. Done criteria (each chunk; then the lead)
1. `pnpm exec vitest run plugins/team/test` → 0 failed (A1, A2, C, E).
2. `pnpm exec vitest run plugins/workspace-jj/test` → 0 failed (B).
3. `pnpm exec vitest run packages/runtime/test/guest-exposure.test.ts packages/runtime/test/team-exposure.test.ts` → pass (D).
4. `pnpm exec vitest run apps/tui/test/team.test.ts` → pass (F).
5. `node --run typecheck` → 0 errors; `pnpm exec oxlint <changed files>` → 0 errors and no ratchet raise; `pnpm exec oxfmt <changed files>`.
6. Lead: `node --run lint:unused`; a recorded CLI session with two homes (`mao team create/invite/join/feed`,
   `mao thread-of HEAD`) saved to `plugins/team/artifacts/cli-session.txt`; add Amp to `COMPARISON.md`,
   `plans/15-inspiration.md` and the watchtower sources; update `plans/04` (team space = `DECIDED` design here).

## 8b. Traps
1. Use `node --run`, not `pnpm run`. Two-installation tests bind ports and sign: use `it.live` with an explicit
   timeout and its reason, and rerun a timeout alone before reporting it.
2. Never `import { reconcile } from '@maocode/federation/...'` impl internals: only contracts and `kernel.invoke`.
3. `threads.list` drops remote rows when `project` is set (`federation/src/plugin.ts:838`). The feed must not rely
   on it.
4. Grant TTL is capped at 90 days (`contracts.ts` `TtlMillis`).
5. Executors in `thread-410c9f` must run no jj writes there; use their own `agent-<name>`.

## 9. Open questions (defaults used when unanswered)
1. Should steering need the owner's live approval (a pending request the owner accepts) instead of being direct at
   `steerable`? Default: direct, still gated by the owner's members roles.
2. Should visibility be time-boxed like Amp (7-day multiplayer TTL)? Default: the grant TTL is 30 days and renewed
   while the level stays set.
3. Git-worktree integrate and the agent's own shell commits (`git commit` / `jj commit` in bash) get no trailer in
   v1. Is env injection worth adding (`JJ_CONFIG` with `templates.commit_trailers`, a git `commit-msg` hook)?
4. Should rosters have several admins? Default: only the owner, and a member leaves on their own.
5. Should a link open on the owner's served UI for someone who is not a member (a guest login link)? Default: no;
   `mao open` resolves only for grant holders.

## Lead decisions 2026-11-26 17:30

1. At `steerable`, a teammate's steer goes through directly (live), still limited by the owner's member roles; approvals of runs stay the owner's.
2. No 7-day expiry: grants renew every 30 days while the level stays set; downgrade/removal revokes at once.
3. Agent-made commits in its own shell get the trailer too, as chunk G after C (JJ_CONFIG trailer template + a git `commit-msg` hook injected only into agent shells), not in v1.
4. Several admins: the creator can promote members to admin (and demote); at least one admin always remains.
5. Outside-team viewers: later, through the invite flow's guest login (plans invite-collab), not in v1.
6. Lead adds Amp to COMPARISON.md, plans/15 and the watchtower sources.
7. User 18:05: commit tracking must be easy to turn off. Chunk C: setting `team.commitTrailers` (on | off, default on), per installation, project and thread, plus `MAOCODE_NO_TRAILERS=1`; off means no trailer at all; shown in Settings and `mao config`.

## Teams v2 (2026-11-29): a team is a federated organization

Base `main@origin` `jj:71a1bddc`. This section supersedes §4.1–§4.7 for the model, the grants and the join path. It keeps
the signed roster (now the signed replica of an organization's member list), the repo key, comments, trailers and
`team.resolve`. Why: the team v1 plugin grew a second identity, a second invite and a second grant mechanism beside
`plugins/members`, `plugins/invites` and `plugins/capabilities`; the federation contracts already decide how authority
works ([04-federation-multiplayer.md](../04-federation-multiplayer.md), [invite-collab.md](invite-collab.md)).

| #    | Decision                                                                                                                                                                                                                                    | Status   | Why                                                                                                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TV1  | A team is a `plugins/members` organization whose members are federated participants, plus a per-project/thread grant policy, plus an owner-signed roster replica.                                                                           | DECIDED  | Resource-scoped authority, no central server (plans/04 §Direction); one concept for a team, an org and a roster of addresses.                                                             |
| TV2  | A member's identity is the participant `did:key` (`identities.ensure`); an installation DID and URL are only where that participant is reached. `TeamRoster` gains `repos: RepoKey[]` (v1's `repoKey` stays the first) and `joinPolicy`.     | DECIDED  | One person's laptop and Linux box are one member at two addresses, not two members (v1 §4.1 grouped by installation).                                                                     |
| TV3  | Team roles are the org's `members` roles; `TeamRole admin\|member` and the parallel `team_roles` mapping go away. Admin actions on the owner travel as `peers.call` and are decided by `members` on the owner.                              | DECIDED  | `members` already carries roles, operation patterns and peer-sourced members; a second role table is D1 in the audit.                                                                     |
| TV4  | Invites: `members.invite` for the org, delivered as an `invites.create {target:'team', team, role}` link. `team_invites` and its hashed codes are dropped.                                                                                 | DECIDED  | One invite plugin (invite-collab §2 + lead decisions `:273-279`); a link carries the code and the owner address in one string.                                                            |
| TV5  | Join policies `invite \| request \| open`, default `request`. `open` auto-admits through policy; `request` files a signed `members.request {org, note}` decided by any org admin with `members.decide {request, allow, confirm:true}`, `approval: true`, human-only. | DECIDED  | The request→decide shape already exists (`pairing.decide`); `members.request/requests/decide` serves every org, not only a team (Slack admin approval, Live Share `guestApprovalRequired`). |
| TV6  | A visibility level is a rights preset applied through `threads.share {with, rights, until?}` / `threads.unshare`: `team` = `[read]`, `steerable` = `[read, queue, steer]`. Reconcile diffs wanted shares against `shares.list`; `team_grants` becomes a view of it. | DECIDED  | `threads.share` already issues the federation capability for a peer participant, as `invites.claim` does; v1's `grants.ts` issued raw capabilities itself (D3).                            |
| TV7  | Steering is a right with `until`; ask-to-steer is `members.request {kind:'steer', thread, minutes}` (default 60 min, 7 d max) whose allow grants `queue\|steer` until then. `approve` is in no preset and in no request kind.              | DECIDED  | Lead decision 2026-11-26 #1 plus Amp's TTL range; approving a run stays the owner's (decision 4).                                                                                         |
| TV8  | Feed rows land in the federation remote-thread cache (`federation_remote_threads`) with a `run` column; `team.recent` reads the cache filtered by team instead of calling every member in turn. `team_feed_snapshot` is dropped.             | DECIDED  | The cache and `threads.list` finalize already refresh held remote threads; v1's feed was sequential with no timeout (audit gaps a, b, D9).                                                |
| TV9  | Never shared, pinned by a test: secrets and `secret:*` values, composer drafts and `drafts` documents, local paths, personal memory, private threads and their titles, unredacted tool output, approval payloads, env and process lists.     | DECIDED  | `peers.redact` decides the wire; the roster and feed must not become a second leak path (§2.5 of the batch plan).                                                                         |
| TV10 | Revocation is `threads.unshare` ⇒ capability revoke ⇒ `members.changes` ends that member's live watch and presence within one poll; leaving is `members.remove` on self plus forgetting the replica.                                         | DECIDED  | Golden rule 7 (live views end when access is revoked) and VISION 6.7 already require exactly this.                                                                                        |
| TV11 | `runs.elsewhere {probe?}` is one query reading other plugins by operation id; without `probe` it is local-only and zero network; with `probe` it budgets 2 s per peer, 4 at once, 5 s total, and reports an unreachable peer as a row with a hint. | DECIDED  | "Off by default for anything that spends network on its own"; a silent peer must never read as an empty answer.                                                                           |
| TV12 | Several teams per installation stay; the web Team panel and the TUI `/team` get a switcher, and each panel instance keeps its own selection.                                                             | DECIDED  | Already true in storage; only the surfaces assume one team (AGENTS writing-plugins rule 7 for panel state).                                                                               |
| TV13 | No name for a team of its own in storage: the org id is the team id, the roster is a view of it. `team.*` remain the user-facing operations and stay `@admin`.                                              | DECIDED  | A parallel team id would be a second identity for the same thing (coherence filter: no parallel concept).                                                                                  |
| TV14 | v1 decoding: a stored v1 roster (no `repos`, no `joinPolicy`, no participant grouping) is read as one repo, `joinPolicy: 'invite'`, one participant per member.                                              | DECIDED  | Nobody loses a team on upgrade; the schema keeps `repoKey` alongside `repos`.                                                                                                              |
| TV15 | When the owner installation is unreachable, a joiner's request is held locally and offered again on the next connect, with "still pending, not sent yet" in the answer.                                        | OPEN     | Needs a queue inside `members` (deferred row in [31](../31-deferred.md)); the default until then is a refused send with the hint to retry.                                              |
| TV16 | How a host URL in a roster is trusted on first use: reuse the `pairing` code, or trust the roster's signature and pin the URL.                                                                                  | OPEN     | Pinning needs a place to store the pin per participant; pairing already gives a human-checked code, and choosing it changes what "join by link" means.                                   |
| TV17 | Key rotation and recovery of an installation key without a central directory ([04](../04-federation-multiplayer.md) leaves it `OPEN`): does a rotated key keep the same participant?                              | OPEN     | Decides whether a roster entry follows a person or a key; deferred until federation has a rotation story ([31](../31-deferred.md)).                                                     |
| TV18 | `COMPARISON.md` columns for Linear, Slack, Live Share, Zed channels and tmate: the file header says watchtower renders it, so the five projects, their cohort and one curated cell per feature row go into `plugins/watchtower/src/catalog.ts` before a re-render. | OPEN | A hand edit of `COMPARISON.md` drifts and `regen --check` does not cover it, so this needs an order that owns `plugins/watchtower`. The cells to curate are in [15-inspiration.md](../15-inspiration.md#team-collaboration-several-teams-joining-escalating-grants-2026-11-29) rows LN1–TM2. |

