# The palette ranks by match quality (r113)

One scratch instance (`node verification/src/scratch/main.ts up`, scripted model, no tokens), one thread, the
`workstream` builtin enabled so `Open Work` exists: the command palette opened from its own button (desktop) or with
Mod+K (phone), the query `work` typed.

| File                       | Viewport | Pixels   | Scheme | Fixture / action list                                                     |
| -------------------------- | -------- | -------- | ------ | ------------------------------------------------------------------------- |
| `palette-work-desktop.png` | 1280×800 | 1280×800 | light  | fresh scratch home; one thread; Command palette; type `work`              |
| `palette-work-phone.png`   | 390×844  | 390×844  | light  | the same, Mod+K opening it (the drawer row sits under the thread's layer) |

Measured on the live page: the first row of the open palette is `Open Work` at both widths, followed by
`Work in the folder`, `Work in a new workspace`, `Open Workspaces`; the two thread commands whose keywords say
`workspace` are gone from the list because the free-text query names no word of them. On the previous ranker the same
query led with those thread commands.

The panel side of this batch is on the width line (`README.md` in this folder).
