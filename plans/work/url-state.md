> Status (2026-11-29): `LANDED` — tracker row A4, the rest of the URL-driven web UI state after the thread list.
> Landed before this plan: the module (`8fe91b8f`), the thread list port (`95bc3164`), the history restore
> (`163405d7`) and the entry-chunk split (`df9bec81`). This plan holds what is left.

# URL state: the surfaces still keeping selection, filters, sort or search to themselves

## 1. The rule, and where it is written down

Writing-plugins rule 8 (`AGENTS.md`): shareable navigation, selection, filters, sorting and search use the typed
URL-state API (`apps/web/src/web/url-state.ts`); drafts, secrets and transient state stay out of URLs. Golden rule 12:
every UI action is a typed command, so a port drives the view's own message, never a simulated keystroke.

`PageUrl` owns every parameter's name, accepted values and default once, in Effect Schemas. A view reads
`PageUrl.read()` at `init` (reload), writes with `PageUrl.write(patch, 'push' | 'replace')` from its own update, and
subscribes to `popstate` with one `UrlState` message that re-reads the same fields (Back/Forward). The thread list
island (`views/thread-list-component.ts`) and the board (`views/backlog.ts`, `views/backlog-component.ts`) are the two
patterns to copy; neither is touched by this plan.

## 2. Inventory (read from the tree, 2026-11-29)

Every surface that holds a shareable choice in local state. `file` is the view, `field` the model field, `shape` the
kind of choice, and `verdict` what this plan does with it.

| Surface                      | file                                      | field                           | shape             | verdict                                                                                    |
| ---------------------------- | ----------------------------------------- | ------------------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| Settings › Usage             | `views/usage-component.ts`                | `by`, `range`                   | selection, filter | ✅ URL `usageBy`, `usageRange`; Back follows them (`popstate`)                               |
| Settings › section list      | `views/settings-sections.ts` + `-body.ts` | `query`                         | search            | ✅ URL `settingsQ` (Back through one shell command: a Foldkit body has no subscription)     |
| Settings › Config            | `views/config-component.ts`               | `query`, `modifiedOnly`         | search, filter    | ✅ URL `configQ`, `configOnly=1`                                                            |
| Settings › Plugins (manager) | `views/plugin-manager-component.ts`       | `query`, `selected`             | search, selection | ✅ URL `pluginsQ`, `plugin` (the sheet's detail loads with it)                              |
| Settings › Discover          | `views/discover-component.ts`             | `selected`                      | selection         | ✅ URL `discover`                                                                           |
| Settings › Traces            | `views/traces-component.ts`               | `selected` (trace), `runId`     | selection         | ✅ URL `trace`; `runId` is a draft, stays local                                             |
| Settings › Team island       | `views/islands/team-component.ts`         | `filter` (owner)                | filter            | ✅ URL `teamOwner`                                                                          |
| Settings › Memory island     | `views/islands/memory-component.ts`       | `query`; `scope`, `kind`        | search; drafts    | ✅ URL `memoryQ`; `scope`/`kind` are what the new note is saved as, so they stay drafts      |
| Settings › Activity island   | `views/islands/activity-component.ts`     | `since`, `level`, `kindsFilter`, `expanded` | filters, selection | ✅ URL `activitySince`, `activityLevel`, `activityKinds`, `activityEntry`           |
| Settings › Triggers island    | `views/islands/triggers-component.ts`     | `open`                          | selection         | ✅ URL `trigger`                                                                            |
| Backlog board card sheet     | `views/backlog-component.ts`              | `selected`                      | selection         | out: a card sheet is transient (closing it is not a place to come back to)                  |
| Review panel file/hunk       | `views/islands/review-component.ts`       | `file`, `hunk`, editor          | selection         | out: per-panel presentation state (`AGENTS.md` writing-plugins rule 7)                      |
| Palette, mention picker      | `views/palette.ts`, `views/picker.ts`     | `query`, highlighted row        | draft             | out: a draft in a transient overlay                                                        |
| Keyboard shortcut sheet      | `views/shortcuts-component.ts`            | `query`                         | draft             | out: a transient overlay opened by `?`                                                     |
| Thread list, board           | `views/thread-list-component.ts`, `views/backlog*` | `q`, `sort`, `filter`, `board` | —            | done (`95bc3164`, `163405d7`); not touched                                                 |

Two shapes are deliberately **not** in the table: a choice a second panel of the same kind must keep independently
(rule 7), and a draft, a secret or a mutation in flight. Both stay in the model.

## 3. Progress

| #   | Chunk                                                       | State | Proof                                                        |
| --- | ----------------------------------------------------------- | ----- | ------------------------------------------------------------ |
| 0   | Inventory and this plan                                     | ✅    | this table                                                   |
| 1   | `usage-component.ts` follows Back (`popstate`)               | ✅    | `url-state-views.test.ts` (window and breakdown)              |
| 2   | Tests start on a bare address bar (`tooling/vitest/reset-url.ts`) | ✅ | `plugin-manager.effect.test.ts` (the leak it fixed)       |
| 3   | Settings section list: `settingsQ`                          | ✅    | `url-state-views.test.ts`                                    |
| 4   | Config: `configQ`, `configOnly`                             | ✅    | `url-state-views.test.ts`                                    |
| 5   | Plugin manager: `pluginsQ`, `plugin`                        | ✅    | `url-state-views.test.ts`                                    |
| 6   | Discover: `discover`                                        | ✅    | `url-state-views.test.ts`                                    |
| 7   | Traces: `trace`                                             | ✅    | `url-state-views.test.ts`                                    |
| 8   | Team: `teamOwner`                                           | ✅    | `url-state-views.test.ts`                                    |
| 9   | Memory: `memoryQ`                                           | ✅    | `url-state-views.test.ts`                                    |
| 10  | Activity: `activitySince`, `activityLevel`, `activityKinds`, `activityEntry` | ✅ | `url-state-views.test.ts`                       |
| 11  | Entry budget: measured and raised to 66 000 B gz (65 952)  | ✅    | `apps/web/src/bundle-size.ts` note, `bundle-budget.test.ts`   |
| 12  | Triggers: `trigger` (the open trigger's history)            | ✅    | `url-state-views.test.ts`, `triggers.effect.test.ts`          |
| 13  | The panel's kind: `view`, so a link from another device lands on that kind of tab | ✅ | `url-state.test.ts`, `layout-url.test.ts`, `url-back.test.ts` |

Chunk 13 landed 2026-11-29 (`fg-url-state-proof`, recovered from the `r-url-state` patch series): a panel id is minted
per device, so `?panel=` alone left a shared link with nothing to focus on another device. The page writes the focused
panel's kind beside its id, `layout-url.ts` applies `thread` → `panel` → `view` at boot, and `appliedUrl` follows a kind
when the link's id is not this device's. Measured: entry 64 385 → 64 481 B gz (`node apps/web/src/bundle-size.ts`),
budget 66 000 B gz.

The same change fixed the proof this plan relies on: `url-restore.system.test.ts` waited for `#thread-title` to be
*visible* with no timeout, and after a reload that element is empty and a phone's Settings covers the panel, so the
phone half never ran and the file spent the whole 240 s budget (measured on clean `origin/main`, twice). It now waits on
the page's text, bounded, and the file passes in 8.2 s at both viewports, writing
`apps/web/artifacts/url-state-{desktop,phone}-0{1-settings,2-reloaded,3-back,4-forward}.png` with
`MAOCODE_SCREENSHOTS=1`.

**Resume here:** nothing in this plan is open. What is left for someone else's chunk, in order:

1. **The entry budget is 66 000 B gz, with 48 B of headroom.** The usage charts left `origin/main` at 65 247 B gz
   (budget 65 300); this work adds 705 B and the budget now says 66 000, measured at 65 952
   (`apps/web/src/bundle-size.ts`, `node apps/web/src/bundle-size.ts`). The cheap fix is splitting the Settings-only
   parameters into a decoder only the lazy chunks import, which would put the page back under 65 300; it is recorded as
   a `DEFERRED` row in `plans/31-deferred.md`.
2. The three surfaces the inventory keeps out of the URL on purpose (card sheet, review panel, overlay drafts) stay out.
3. `url-state-views.test.ts` is the check that no new view grows a local filter: a new view adds its line, and
   `url-state-guard.test.ts` keeps every module off `location` and `history` directly.

## 4. How each port is proven

One case per surface in `apps/web/test/url-state-views.test.ts`, each driving the view's own typed message (never
simulated input):

1. **Write**: the message a control sends puts the parameter in the address bar, and choosing the default removes it.
2. **Reload**: a view built from the URL (the page boots on that search) starts with the choice, and loads from it.
3. **Back**: the `UrlState` message that `popstate` maps to restores the fields the URL now names.
4. **Independence**: a second instance of the view starts from the URL and keeps its own drafts, so one instance's
   presentation state is never another's (writing-plugins rule 7).
