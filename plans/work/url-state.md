> Status (2026-12-01): `IN PROGRESS` — tracker row A4, the rest of the URL-driven web UI state after the thread list.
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

## 2. Inventory (read from the tree, 2026-12-01)

Every surface that holds a shareable choice in local state. `file` is the view, `field` the model field, `shape` the
kind of choice, and `verdict` what this plan does with it.

| Surface                          | file                                            | field                                   | shape                 | verdict                                                                       |
| -------------------------------- | ----------------------------------------------- | --------------------------------------- | --------------------- | ----------------------------------------------------------------------------- |
| Settings › Usage                 | `views/usage-component.ts`                      | `by`, `range`                           | selection, filter     | ✅ writes the URL (`163405d7` left it); **no `popstate`** — Back does not move it |
| Settings › section list          | `views/settings-sections.ts` + `-body.ts`       | `query`                                 | search                | port: `settingsQ`                                                             |
| Settings › Config                | `views/config-component.ts`                     | `query`, `modifiedOnly`                 | search, filter        | port: `configQ`, `configOnly`                                                 |
| Settings › Plugins (manager)     | `views/plugin-manager-component.ts`             | `query`, `selected`                     | search, selection     | port: `pluginsQ`, `plugin`                                                    |
| Settings › Discover              | `views/discover-component.ts`                   | `selected`                              | selection             | port: `discover`                                                              |
| Settings › Traces                | `views/traces-component.ts`                     | `selected` (trace), `runId`             | selection             | port: `trace` (`runId` is a draft, stays local)                               |
| Settings › Team island           | `views/islands/team-component.ts`               | `filter` (owner)                        | filter                | port: `teamOwner`                                                             |
| Settings › Memory island         | `views/islands/memory-component.ts`             | `query`, `scope`, `kind`                | search, filter        | port: `memoryQ`, `memoryScope`, `memoryKind`                                  |
| Settings › Activity island       | `views/islands/activity-component.ts`           | `range`, `kindsFilter`, `entry`         | filter, selection     | port: `activityRange`, `activityKinds`, `entry`                               |
| Backlog board card sheet         | `views/backlog-component.ts`                    | `selected`                              | selection             | out: a card sheet is transient (closing it is not a place to come back to)     |
| Review panel file/hunk          | `views/islands/review-component.ts`             | `file`, `hunk`, editor                  | selection             | out: per-panel presentation state (`AGENTS.md` writing-plugins rule 7): two review panels keep their own file |
| Palette, mention picker          | `views/palette.ts`, `views/picker.ts`           | `query`, highlighted row                | draft                 | out: a draft in a transient overlay                                           |
| Keyboard shortcut sheet          | `views/shortcuts-component.ts`                  | `query`                                 | draft                 | out: a transient overlay opened by `?`                                        |
| Thread list, board               | `views/thread-list-component.ts`, `views/backlog*` | `q`, `sort`, `filter`, `board`      | —                     | done (`95bc3164`, `163405d7`); not touched                                   |

Two shapes are deliberately **not** in the table: a choice a second panel of the same kind must keep independently
(rule 7), and a draft, a secret or a mutation in flight. Both stay in the model.

## 3. Progress

| #   | Chunk                                                       | State | Proof                                                        |
| --- | ----------------------------------------------------------- | ----- | ------------------------------------------------------------ |
| 0   | Inventory and this plan                                     | ✅    | this table                                                   |
| 1   | `usage-component.ts` follows Back (`popstate`)               | ⬜    | `apps/web/test/url-state-views.test.ts`                      |
| 2   | Settings section list: `settingsQ`                          | ⬜    | `url-state-views.test.ts`, `settings-sections.test.ts`       |
| 3   | Config: `configQ`, `configOnly`                             | ⬜    | `url-state-views.test.ts`                                    |
| 4   | Plugin manager: `pluginsQ`, `plugin`                        | ⬜    | `url-state-views.test.ts`                                    |
| 5   | Discover: `discover`                                        | ⬜    | `url-state-views.test.ts`                                    |
| 6   | Traces: `trace`                                             | ⬜    | `url-state-views.test.ts`                                    |
| 7   | Team: `teamOwner`                                           | ⬜    | `url-state-views.test.ts`                                    |
| 8   | Memory: `memoryQ`, `memoryScope`, `memoryKind`               | ⬜    | `url-state-views.test.ts`                                    |
| 9   | Activity: `activityRange`, `activityKinds`, `entry`         | ⬜    | `url-state-views.test.ts`                                    |

**Resume here:** chunk 1 (Usage follows Back). Chunks 2–9 are the ports, smallest first; each is one commit and one
`url-state-views.test.ts` case. When they land, what is left is the three surfaces the inventory keeps out of the URL
on purpose (card sheet, review panel, overlay drafts) — `url-state-views.test.ts` is the check that no new view grows a
local filter, one case per surface, and a new view adds its line.

## 4. How each port is proven

One case per surface in `apps/web/test/url-state-views.test.ts`, each driving the view's own typed message (never
simulated input):

1. **Write**: the message a control sends puts the parameter in the address bar, and choosing the default removes it.
2. **Reload**: a view built from the URL (the page boots on that search) starts with the choice, and loads from it.
3. **Back**: the `UrlState` message that `popstate` maps to restores the fields the URL now names.
4. **Independence**: a second instance of the view starts from the URL and keeps its own drafts, so one instance's
   presentation state is never another's (writing-plugins rule 7).
