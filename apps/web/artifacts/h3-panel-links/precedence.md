# Panel link precedence: a shared link lands on its view (h3-6)

`applyThreadUrl` (`apps/web/src/web/layout-url.ts`) applied a shared link's `panel` id before looking at `view`. Panel ids
are minted per device from the layout's own sequence (`p<seq>`), so `?panel=p2&view=usage` sent from the phone focused
this device's `p2` whenever both devices had minted a `p2` — here Traces — instead of the Usage tab the link meant.
A thread open in two groups ignored the link's panel hint too: the first copy of that thread won.

## Precedence now

1. `thread` — names a thread, not an id: focus the tab already showing it, or open one beside the focused tab.
2. `panel` — the sender's id, honoured when the link carries no `view`, when this device's tab is a thread tab (a thread
   tab never agrees with a plugin kind, so the id is the only thing such a link can name), or when its kind is the
   `view` the link names.
3. `view` — the kind, when the panel id is foreign or means another kind on this device.
4. Nothing matches — the restored layout comes back untouched; a link never opens a view this device does not mount.
5. `thread` outranks both: the thread is focused first, and its `panel` hint picks among duplicate copies of that same
   thread rather than naming a different tab.

## The defect, as it was

| Step               | Before                                                                 | After                                                                                  |
| ------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `named` (`p2`)     | focused whenever the id existed here                                   | focused only when the id agrees with `view` (or is a thread tab, or carries no `view`) |
| fallback to `view` | only reached when this device never minted the id                      | reached whenever the id exists but means another kind                                  |
| no kind mounted    | the foreign-id case returned the layout; the colliding-id case did not | both return the layout untouched                                                       |
| duplicate thread   | `find` took the first copy `Object.values(panels)` returned            | the copy whose id the link's `panel` names, else the first                             |

The named-tab lookup is unchanged in shape (`document.layout.panels[panelId]`), so a same-device link that names a tab
it does have, with no `view`, still focuses that tab.

## Red, on the unchanged projection

`pnpm exec vitest run apps/web/test/h3-panel-link-precedence.test.ts`, against the parent revision of
`layout-url.ts`:

```
 FAIL  … > a shared panel link lands on its view, not on a coincidental local tab id > focuses the tab of the kind the link names when this device uses that id for another kind
AssertionError: p2 here is Traces; the link means Usage: expected 'p2' to equal 'p5'
 FAIL  … > a shared panel link lands on its view, not on a coincidental local tab id > leaves the layout alone when the link names a kind this device has no tab of
AssertionError: no Usage tab is mounted, so nothing is opened or focused: expected { version: 2, layout: { …(7) }, …(1) } to equal { version: 2, layout: { …(7) }, …(1) }
 FAIL  … > a shared thread link > focuses the duplicate the panel hint names
AssertionError: the dock copy the link hints at is the one focused: expected 'g1' to equal 'g2'
      Tests  3 failed | 3 passed (6)
```

The three passing cases on unchanged code are the guards: a link whose id agrees with its kind, a panel-only link, and a
thread link whose hint names no copy keep their old behavior.

## Green after the change

```
 ✓ |unit| apps/web/test/h3-panel-link-precedence.test.ts (6 tests)
 ✓ |unit| apps/web/test/layout-url.test.ts (3 tests)
```

## What a person sees at 390 px

The projection only changes which group is active and which tab in it — no group moves, resizes, or docks — so the
360 px dock-pane geometry is untouched. On a phone the focused tab is revealed by the tab strip the shell already
scrolls, and the cross-device case is the one that mattered: a link sent from the desktop (`?panel=p2&view=usage`) now
opens the phone's own Usage tab instead of its Traces tab, without adding a tab or a group.

## Captures

The four captures this order owns — `desktop-light.png`, `desktop-dark.png`, `phone-light.png`, `phone-dark.png` at
1280×800 and 390×844 on one scripted fixture — were **not** produced on this host: the dispatch bars browser and
server runs on this Mac. The states to shoot, on the fixture where the tree holds Traces and Usage and a thread is
duplicated in the left dock:

1. both devices' `p2` collides: load `?panel=<the Traces tab's id>&view=usage` — the Usage tab is focused, Traces is
   not;
2. the duplicate thread: load `?thread=<id>&panel=<the dock copy's id>` — the dock copy is focused, not the tree copy.

A `NOTRECODE_SCREENSHOTS=1` run of `apps/web/test/url-restore.system.test.ts` (which already writes `url-state-*`
frames and drives thread/panel/settings links through a reload and Back/Forward) is the walk that reaches them.

## Checks run here

- `pnpm exec vitest run apps/web/test/h3-panel-link-precedence.test.ts apps/web/test/layout-url.test.ts` — 9 passed.
- `pnpm exec vitest run apps/web/test/url-restore.system.test.ts` — 1 passed.
- `node --run lint`, `node --run fmt:check`, `node --run typecheck` — see the commit messages.
