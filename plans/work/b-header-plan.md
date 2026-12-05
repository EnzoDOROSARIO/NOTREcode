# B-header: Open in editor + Land in the thread's top bar

Owner r19 item 3, `DECIDED` ([r19-research](r19-research.md) §8): no new slot. Two items in `thread.header.actions`:
an "Open in editor" picker listing only the editors found on the host, and a Land button that runs the existing landing
command (`workspaces.integrate`) behind its confirm dialog and says "N to land". Planner: read-only research, 2026-12-05.

## Borrowed (rule 9)

| From | Took | Left |
| --- | --- | --- |
| t3code `packages/contracts/src/editor.ts` `EDITORS` (MIT) | Editor table as data: id, label, CLI names, `launchStyle` (`goto` = `-g path:line`, `direct-path` = `path:line`, `line-column` = `--line N path`) | WSL/PowerShell paths, Kiro/Trae/Antigravity rows |
| t3code `externalLauncher.ts` `buildAvailableEditors` | Detection = CLI on `PATH`, server-side, cached 60 s; detached launch | `readGraphicalSessionEnv` D-Bus probe (Linux desktop; later) |
| t3code `OpenInPicker.tsx` | Split button: press opens the preferred editor, chevron lists the others; last pick becomes preferred; "file manager" entry | Remote `vscode://` links (deferred, below), brand icons |
| Codex app / Claude Code desktop | Top-right order: Open, what changed (+N −M), where it goes (Land/Commit) | Commit/PR menus (pull-request panel already exists) |
| DSH (r5-img6) | "Own workspace · N to land ⌄" chip, quiet 28 px `headerChip` | — |
| maocode `fs.reveal` (`plugins/tools-core/src/reveal-file.ts`) | Owner-only guard (`CurrentInvocation.participant` = `localParticipant`), spawn via `effect/process`, `RevealRefused`-style error with a hint | — |
| maocode `workspaces` island (`plugins/workspace-jj/src/ui/workspaces.ts:118-175`) | `AskConfirm` through `PageDialog`/`askPerson`, `Integrate` command, notice/error text | — |

Adopt/port/build: **port** the editor table and launch styles from t3code (keep MIT provenance in a header comment),
**build** the op/island on maocode contracts, **adopt** `workspaces.integrate` unchanged for Land.

## Decisions taken here (planner)

1. New plugin `plugins/host-open` (the opener `additions-2026-12-04.md` A2 names), ops `host.editors` (query) and
   `host.open` (mutation). A2's markdown `PathOpener` later reuses `host.open`; one concern, one system.
2. The target is resolved server-side from the thread, never a client path: the thread's `workspace.root` (its JJ
   workspace when it has one, else its project); `path` is optional and confined to that root like `fs.reveal`.
3. Preferred editor = last opened, stored by `host.open` in the plugin's store, returned by `host.editors.preferred`;
   config `editor` (optional id) overrides it. Per installation, so it follows the owner across devices.
4. The picker shows only on the server's machine (`onServerMachine(location.hostname)`, `packages/web-plugin/src/viewer.ts`)
   and only when `host.editors` lists ≥ 1; otherwise it draws nothing (no dead end; the op also refuses remote callers).
5. Land lives in the workspace chip's island (one `workspaces.status` read, one subscription): the chip loses its
   "N to land" text, a sibling button "↑ N to land" takes it. Hidden at 0 ahead or without a workspace. The chip menu
   gains "Land into main…" so keyboard and folded/phone users reach it too.
6. Both actions are typed page commands (golden rule 12): `page.hostopen.open { threadId, editor }` and
   `page.workspacejj.land { threadId }` (`destructive: true` so the palette confirms; `authority: 'human'`).

## Slices, in landing order

### S1 `host.editors`: detect the host's editors — `feat(host-open): list the editors installed on the host`
Files: `plugins/host-open/{package.json,README.md,src/index.ts,src/plugin.ts,src/contracts.ts,src/editors.ts,src/detect.ts}`;
pinned lists (`packages/runtime/test/builtins.test.ts`, `runtime.test.ts`, `apps/cli/test/w1.test.ts`,
`packages/runtime/distribution.json`, apps/tui screen-plugins snapshot); `node --run regen`.
Failing first: `plugins/host-open/test/editors.test.ts` "lists only the editors whose CLI is on PATH": a scratch dir
with executable `code` and `zed` stubs as the whole `PATH` → `{ editors: [vscode, zed] }` in table order; empty PATH →
`[]`; a non-executable `cursor` file is not listed.
Behaviour:
1. `editors.ts`: `const editors = [{ id, label, commands, launchStyle, macApp? }]`: VS Code `code`, VS Code Insiders,
   Cursor `cursor` (`--classic`), Windsurf `windsurf`, VSCodium, Zed `zed|zeditor`, IntelliJ `idea`, WebStorm `webstorm`,
   PyCharm, GoLand, RustRover, CLion, Fleet; Sublime `subl`; plus `file-manager` (always on macOS/Windows; Linux when
   `xdg-open` is on PATH).
2. `detect.ts`: walk `PATH` entries with `FileSystem` (stat + exec bit; no spawn, no `which`); on macOS also
   `macApp` bundles under `applicationsDirs` (option, default `['/Applications', '~/Applications']`) resolve to
   `<app>/Contents/Resources/app/bin/<cli>` or the JetBrains Toolbox script. Cache `cacheMillis` (default 60 000),
   one span `editors detect` with the count.
3. Output `{ editors: Array<{ id, label }>, preferred: NullOr(id) }`. Query, readOnly, exposed on every channel
   (`mao host editors`).

### S2 `host.open`: open the thread's folder in one — `feat(host-open): open a thread's workspace in a host editor`
Files: `plugins/host-open/src/{contracts.ts,open.ts,plugin.ts}`, `README.md`; regen; recorded CLI output in
`plugins/host-open/artifacts/`.
Failing first: `plugins/host-open/test/open.test.ts` (real spawner): a stub `code` that writes its argv to a file and
exits 0 → `host.open { thread, editor: 'vscode', path: 'src/a.ts', line: 42 }` leaves `-g <root>/src/a.ts:42`;
`zed` → `<root>/src/a.ts:42`; `idea` → `--line 42 <root>/src/a.ts`; no path → the root alone; a non-owner participant →
`OpenRefused { reason: 'remote-caller' }`; `path: '../x'` → `PathOutsideWorkspace`; editor not detected →
`EditorNotFound` whose hint names the detected ones; a second call reads `preferred` = the last editor.
Behaviour: input `{ thread: ThreadId, editor: EditorId, path?: RelativePath, line?: PositiveInt }`; description says
"opens a window on the server's screen; runs only when the user asked". Spawn detached, stdio ignored; wait at most
`launchTimeoutMillis` (default 3 000) for an exit: non-zero → `OpenRefused { reason: 'launch-failed' }` with the
program named; still running → success (JetBrains CLIs block). Span `editor open` (editor id only). Output
`{ editor, target }`.

### S3 Header picker — `feat(host-open): Open in editor picker in the thread header`
Files: `plugins/host-open/src/ui-metadata.ts` (SlotItem `host-open.picker`, slot `thread.header.actions`,
`before: 'reviews.diff-stat'`; PageCommand `page.hostopen.open`, palette rows over `host.editors` → "Open in Zed"),
`plugins/host-open/src/ui/picker.ts` (island, `headerChip` + `@effect/ui-kit` `Menu`, like `workspace-chip.ts`),
`apps/web/test/top-bar-chips.system.test.ts` (extend), screenshots under `plugins/host-open/screenshots/`.
Failing first: `plugins/host-open/test/picker.effect.test.ts` (HtmlScene, as `workspace-jj/test/workspace-chip.effect.test.ts`):
resolve `Load` with `[vscode, zed]`, preferred `zed` → `#open-in-editor` reads "Open", `aria-label` "Open in Zed";
the menu lists exactly VS Code and Zed (no Cursor row); pressing the main part runs `Open { editor: 'zed' }`; picking
VS Code runs `Open { editor: 'vscode' }`; `[]` → nothing drawn; `remote: true` → nothing drawn.
Behaviour: split control, 28 px, radius 4–6 px: `[⧉ Open | ⌄]`; menu head "Open <workspace name> in", rows = detected
editors (checkmark on preferred), separator, "Finder"/"File manager" (runs existing `page.toolscore.reveal { path: '.' }`
only when that command is contributed). Failure → the button's `data-tip` shows the error's hint for 4 s and the menu
stays openable. Keyboard: Tab to it, Enter opens preferred, Alt+↓/Space on chevron opens the menu, arrows + Enter pick.
Re-reads `host.editors` on menu open (cheap: cached server-side), never on a timer.

### S4 Land button — `feat(workspace-jj): Land button with its confirm in the thread header`
Files: `plugins/workspace-jj/src/ui/workspace-chip.ts` (add `AskConfirm` + `Land` commands, reuse `askPerson` exactly
as `workspaces.ts:118-175`), `plugins/workspace-jj/src/ui-metadata.ts` (PageCommand `page.workspacejj.land`),
`plugins/workspace-jj/test/workspace-chip.effect.test.ts`, `plugins/workspace-jj/README.md`.
Failing first: in `workspace-chip.effect.test.ts`: (a) update "names the workspace…": chip text = "Own workspace",
`[data-land]` button = "2 to land", `aria-label` "Land 2 revisions into main"; (b) "pressing Land asks, Confirm
integrates, then reads again": press → `AskConfirm { title: 'Land 2 revisions into main?', confirmLabel: 'Land' }`;
resolve `Confirmed` → `Land { thread: 't1' }` runs, button `aria-busy` + disabled; resolve `Landed` → `Load` runs again;
(c) Cancel → no `Land`; (d) conflicts → `[data-land-error]` text "2 conflicted revisions against main: resolve them,
then Land again." and the button stays; (e) the menu entry "Land into main…" emits the same ask; (f) `ahead: 0` → no
`[data-land]`. Plus one case in `plugins/workspace-jj/test/workspaces.system.test.ts` only if `page.workspacejj.land`'s
operation mapping is not already covered by `workspaces.integrate` tests (it is a pure mapping: check first).
Behaviour: confirm body lists up to 5 revision descriptions (first line) then "…and N more", then "Rebases onto main,
then moves main. Nothing is pushed." Load keeps the revisions' descriptions (extend `Where` with `revisions: Array<{
changeId, description }>` from `workspacesStatus`). Success notice in `data-tip`: "Landed 2 revisions into main";
`upToDate` → "Nothing to land". Button style: `headerChip.outlined` with an up-arrow mask icon, not a filled primary
(DSH quiet bar); phone: icon + count only, 44 px hit area.

### S5 Proof and docs — `docs(host-open): header Open/Land evidence and decisions`
1. `apps/web/test/top-bar-chips.system.test.ts`: scratch instance with a stub `zed` on the server PATH and a workspace
   2 ahead: header order Open · +N −M · Own workspace · 2 to land; picking Zed writes the stub's argv; Land → dialog →
   Confirm → chip reads "on main". Run via `remote-test.sh` (rule 15), one file.
2. Screenshots desktop 1280 + phone 390 (`MAOCODE_SCREENSHOTS=1`, one local file), looked at: header, open menu,
   Land confirm dialog. Phone: Open folds into ⋯ only if past three items; Land stays reachable.
3. Rows: `plans/15-inspiration.md` (t3code editor table/picker adapted, remote links rejected for now), `plans/31-deferred.md`
   (remote open through `vscode://vscode-remote/ssh-remote+<host>` / `zed://ssh` links from a non-local page; brand icons;
   a `Mod+O` key once A3 plugin keys land; Linux graphical-session env for a boot-started server), `COMPARISON.md` if the
   t3code row lists Open-in. Lead edits VISION.md and `web-thread-ux.md` (not this plan's executor).

## Gates per slice
Single files locally: the slice's test file, `node --run typecheck`, `node --run fmt:check`, `node --run lint:changed`,
`node --run regen -- --check`, `node --run features:check`; S3/S5 also `node apps/web/src/bundle-size.ts`. Batches and
system/browser suites through `remote-test.sh`. Any-plugin-off: `host-open` off → no picker; `workspace-jj` off → no chip, no Land.

## Risks
1. A launch from a server started at boot on Linux may have no `DISPLAY`: the op then fails with `launch-failed` and the
   hint "start maocode from your desktop session"; the D-Bus probe is deferred.
2. Land moves the local base only; it never pushes (unchanged `workspaces.integrate` contract), so the dialog says so.
