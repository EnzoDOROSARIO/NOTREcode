# Browser session lifetime and extension (tracker O13)

Status: `DECIDED` 2026-11-29 (user work order, tracker row O13). A browser/device session's lifetime (8 h idle, 7 d max)
must be extendable, also by an agent for a long session.

## What the code already had (checked 2026-11-29, `main` at `cd953d96`)

- A session's expiry is fixed when it is minted: `web.login`/`web.requestAccess` carry `session_days`
  (`plugins.builtin.web-app.config.sessionDays`, default 30) and `web.redeem` / `web.requestStatus` write
  `expires_at = now + session_days × 24 h` (`plugins/web-app/src/plugin.ts`).
- The resolver refuses a session past `expires_at` or with `revoked_at` set (`plugins/web-app/src/resolver.ts`), and
  `recheck` re-runs that per call, so a live socket dies on its next call.
- Nothing moved an expiry after minting: there is no extension operation, no ceiling, and the served page never showed
  when its own session ends (it kept only the token and the participant in `localStorage`).

## What this row needs, and what is missing

| Piece                                                                          | Status  | Evidence                                                                                                                                    |
| ------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A typed operation that pushes a session's expiry out, on every channel         | done    | `web.extend` + `exposeTools` entry (agent tool, MCP tool, `mao web extend <id> --days`); in `@ui` so the page itself calls it               |
| A configured ceiling (`Schema` option), default leaving today's lifetime as is | done    | `plugins.builtin.web-app.config.sessionMaxDays`, default `sessionDays` (30)                                                                  |
| A past-ceiling extension needs a person, so an agent cannot grant itself one   | done    | `contribute(webExtend).admit` answers `Verdict.ask` past the ceiling; the API cannot widen past it without an approval                       |
| The web shows its own expiry and an Extend action                              | done    | `apps/web/src/web/views/islands/session.ts`, Settings › Session under General (`island:session`); the stored session keeps its id and expiry |
| Extending moves the expiry, the ceiling is enforced, an expired session cannot | done    | `plugins/web-app/test/sessions.test.ts` (two scenarios) + `apps/web/test/session.effect.test.ts`                                             |
| An idle window (8 h) ends an unused session                                    | open    | not implemented: it changes a shipped default (a browser idle over a night signs in again) and needs the user's agreement (plans/31-deferred) |
| A 7 d maximum lifetime as the shipped default                                  | open    | the ceiling ships at today's `sessionDays` (30 d) on purpose ("default ceiling unchanged"); lowering it is one config line once the user agrees |

## Progress

| Chunk | What                                                                                       | State |
| ----- | ------------------------------------------------------------------------------------------ | ----- |
| A     | Plan, VISION line, the two failing tests for `web.extend`                                   | done  |
| B     | `web.extend`, `sessionMaxDays`, store `extendSession`, approval past the ceiling, exposures | done  |
| C     | The page keeps its session id and expiry; Settings › Session shows both with Extend         | done  |
| D     | `features.json` proof, focused checks, commit and push                                      | done  |

Bundle: the entry chunk was 65 928 B gz on `main` against a 66 000 B budget. A new Settings island costs ~84 B, so
two registry loaders (Discover and Workspaces, plus the new one) use the one-line `load: () => import(…)` the approval-mode island
already used (each island module exports `component` and `events`), which bought the room: the entry is 65 985 B gz with
the Session section included, and the budget is unchanged.

Resume here: nothing left in this row. The idle window (8 h) and a shipped 7 d default are the two open questions above;
both need the user's agreement before they change a default, and both are recorded in
[../31-deferred.md](../31-deferred.md).
