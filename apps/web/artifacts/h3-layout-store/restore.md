# Layout store: an owner's layout is the kernel's, and the retired browser key is left alone (HH7)

`layoutStoreLayer` (`apps/web/src/web/shell/layout-store.ts`) had a migration shim, `withBrowserFallback`: when the
kernel returned no document it read the shared `localStorage` key `notrecode.layout`, and every owner save deleted that
key. Pre-release, so the shim is gone — an owner's layout is read and written only through `kernelStore`
(`docklayout.get`/`docklayout.set`, per device), the guest-local store keeps its own `notrecode.layout.<participant>`
key, and `withThreadUrl` still restarts a page on its thread and panel.

## What changed

| Path                    | Before                                                                    | After                       |
| ----------------------- | ------------------------------------------------------------------------- | --------------------------- |
| owner load, empty store | kernel `null` ⇒ the retired `notrecode.layout` document, then the default | kernel `null` ⇒ the default |
| owner save              | `kernel.set`, then `localStorage.removeItem('notrecode.layout')`          | `kernel.set` only           |
| guest load/save         | `browserStore` under `notrecode.layout.<participant>`                     | unchanged                   |
| `~/.dsh` typed URL      | `withThreadUrl` wraps the store last                                      | unchanged                   |

The retired document's root is a two-group split whose second group holds a `usage` panel; the shell's default is one
centre group with the thread list, Usage and Traces in the left rail. Those two shapes are how the test tells which
store answered — the retired one draws its Usage tab in the centre, the kernel one only in the rail.

## Red, on the unchanged store

The order's failing-first script: a device the kernel has never seen, carrying only `notrecode.layout`, opens the page,
splits it (the first change settles the load and saves to the kernel), reloads, and expects the saved split back.

`pnpm exec vitest run apps/web/test/layout-store.system.test.ts` on `layout-store.ts` at `@-`:

```
 × layouts in the kernel > saves per device through docklayout.*, restores presets, and ignores the retired browser layout 8.7s
   AssertionError: the saved split, not the retired browser layout: expected 2 to equal +3
   ❯ apps/web/test/layout-store.system.test.ts:114
```

Three centre groups is the retired document (thread + Usage) with the test's split on top: the shim read the key on
load. Reading it also means the shim deleted it on the next save, the second assertion below the third group.

Green after the change:

```
 ✓ |system| apps/web/test/layout-store.system.test.ts (1 test) 8.7s
```

The test also pins the second half of the order: after the kernel restore the shared key still holds the retired
document byte for byte — an owner save neither reads nor clears it. The old shim's `removeItem` made that assertion
read `null`.

Two failures worth knowing, both found while writing the test:

1. `ready` (`#thread-view [data-wb-root]:not([data-wb-loading])`) waits for the workbench's first paint, not for the
   restore: no `data-wb-loading` attribute exists in the view, so the first render (the in-memory default) matches.
   Corrections that assert straight after `ready` race the load. This test only asserts after a signal that cannot
   happen before the restore settled — a second centre group, or `data-wb-saved` after a change (a save waits for
   `restored`).
2. A page reloaded on the _same_ device does not reach the shim at all: the kernel already holds that device's
   default. The red needs `localStorage.removeItem('notrecode.device')` so the reload mints a device the kernel has
   never seen — the order's "fresh owner device".

## What the reader sees

Nothing new. A device that only has the retired key now starts on the default arrangement instead of a split it never
made, and a browser's `localStorage` stops losing a key the app no longer reads.

## Captures

The four captures this order owns — `desktop-light.png`, `desktop-dark.png`, `phone-light.png`, `phone-dark.png` at
1280×800 and 390×844 — were **not** produced on this host: the dispatch bars the browser evidence runs here. The
states to shoot, once on a verification host:

| Frame           | State                                                                                  |
| --------------- | -------------------------------------------------------------------------------------- |
| `desktop-light` | the split restored from the kernel after the reload, rail showing Threads/Usage/Traces |
| `desktop-dark`  | the same page in dark mode                                                             |
| `phone-light`   | `390×844`: the restored arrangement as the phone draws it                              |
| `phone-dark`    | the same page in dark mode                                                             |

A `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/layout-store.system.test.ts` run fills `desktop-*` only:
the file has a desktop viewport and no `paths.shoot` call today, so a phone frame needs the check at
`360 px`/`390 px` in the workbench walk (`apps/web/test/workbench.system.test.ts`) or a phone leg added here. The
existing workbench frames (`apps/web/artifacts/workbench/desktop-light-07-preset-menu.png`) are the reference for the
menu state.

## Checks run

- `pnpm exec vitest run apps/web/test/layout-store.system.test.ts` — red on `@-` (3 groups, above), green after.
- `node --run lint`, `node --run fmt:check` — see the commit message.

## Not in this order's files

1. `apps/web/test/panel-single.system.test.ts` seeds the retired key and expects a layout restored from it. With the
   shim gone the load ignores that key, so its case has no seam left; it needs a new route (a preset or the URL) or
   deletion. The path is not in this order's `Own:` list — reported, not touched.
2. `apps/web/README.md` item 16 still says "A layout an older build kept in `localStorage` is read once and dropped
   after the first kernel save". That sentence is now false; the README is not in `Own:`.
