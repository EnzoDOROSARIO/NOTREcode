# Instructions island: why each file applies, and what was refused

Settings › Instructions on the real app (`apps/web/src/web/views/islands/instructions-component.ts`): one row per file
`instructions.list` considered, in load order, with its scope, the reason it applied and its size; an `@path` the trust
gate refused shows the refusal and the one command that lifts it instead of content the harness never read; the path of a
loaded document is a button, and Enter reads it.

## Fixture

A scratch home with no provider key, the scripted model and its own `HOME`, so no CLI and no subscription is adopted; the
web dev entry ran with `--project` pointed at the fixture project (`node apps/web/src/dev.ts --port 0 --home <home>
--project <project>`). Every cell is the same fixture:

- `$HOME/.config/notrecode/AGENTS.md` — the global root's file, 26 B.
- `<project>/AGENTS.md` — the project file, 73 B, which imports two paths.
- `<scratch>/outside/RULES.md` — imported from outside the workspace and the global roots, so the trust gate refuses it:
  the row shows no content and the command that trusts it.
- `<project>/docs/GUIDE.md` — imported from inside the workspace, so it loads (42 B).

`web.theme` is the only thing the light and dark cells differ by (`notre config set web.theme '{"mode":"dark","name":"default"}'`
on the scratch home, then the same capture).

## Files

| File                                    | Viewport      | Scheme | Mode                  |
| --------------------------------------- | ------------- | ------ | --------------------- |
| `instructions-light-desktop.png`        | 1280×800      | light  | the list, refusal row |
| `instructions-light-phone.png`          | 390×844 touch | light  | the list, refusal row |
| `instructions-dark-desktop.png`         | 1280×800      | dark   | the list, refusal row |
| `instructions-dark-phone.png`           | 390×844 touch | dark   | the list, refusal row |
| `instructions-reader-light-desktop.png` | 1280×800      | light  | row 2 opened (Enter)  |
| `instructions-reader-light-phone.png`   | 390×844 touch | light  | row 2 opened (Enter)  |
| `instructions-reader-dark-desktop.png`  | 1280×800      | dark   | row 2 opened (Enter)  |
| `instructions-reader-dark-phone.png`    | 390×844 touch | dark   | row 2 opened (Enter)  |

Every cell: same fixture, same steps — open `#open-settings` (on the phone the `Menu` drawer first), the `Instructions`
tab, then, for the reader cells, `[data-instruction="2"] [data-action="read"]`. The settled-state wait was
`#instructions-panel [data-instruction-list]` (the list) and `#instructions-panel [data-instruction-reader]` (the reader).
Captured from commit `64a7fcc7c` plus this change, on a scratch instance taken down afterwards.

## Limits

1. The captures came from Playwright's Chromium at the two widths, not a physical phone: IME behaviour, a finger's hit
   testing and the software keyboard are not shown.
2. `shot`'s scripted path (`verification/src/scratch/main.ts shot`) cannot produce these cells: `up` starts the web entry
   without `--project`, so the island has no project to resolve and draws its "No project open" note. The fixture above
   starts the same entry with `--project` and drives it with Playwright by hand, and the scratch directory is gone.
3. The keyboard cell (Tab to a row, Enter, Back) is exercised in `apps/web/test/instructions-reasons.effect.test.ts`
   rather than photographed.
