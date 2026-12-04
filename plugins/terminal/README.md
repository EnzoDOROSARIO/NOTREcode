# @maocode/terminal

A terminal panel: a login shell (`$SHELL -l`) in the thread's workspace, drawn with xterm.js, that survives page
reloads, kernel restarts and server restarts because the processes supervisor owns it. Owner only.

References: DSH's terminal drawer and dshfiles' `sidebar-terminal` (selection → composer excerpt, MIT, excerpt rules
ported in `src/ui/excerpt.ts`), VS Code's integrated terminal in its Panel (bottom area, ⌘J), Linear/Raycast for the
quiet single-action overlay.

## Operations (`@maocode/terminal/contracts`)

| Operation         | Kind         | What it does                                                                                                           |
| ----------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `terminal.open`   | mutation     | Opens (or finds again, by `key`) `terminal:<thread or here>:<key>`: `processes.start` with `terminal: { cols, rows }`. |
| `terminal.list`   | query        | The terminal processes, newest first; `thread` keeps one thread's.                                                     |
| `terminal.input`  | mutation     | Types into it (`processes.input`).                                                                                     |
| `terminal.resize` | mutation     | Sizes it (`processes.resize`).                                                                                         |
| `terminal.follow` | subscription | Its output byte for byte: the recent screen (2 000 lines), then each chunk (16 ms reads of the log), then `Ended`.     |
| `terminal.close`  | mutation     | Hangs it up and ends its group (`processes.stop`); its log stays readable.                                             |

Every call first checks the caller is the installation owner (its session says so, or an in-process caller rooted at
the owner, as `webmcp` checks) and otherwise fails `TerminalRefused` before anything starts. A non-loopback bind always
has sessions: without `web-auth`, `mao serve` binds loopback only. The terminal ops are in the `@admin` exposure group.

## Panel

`terminal` panel kind, `opensIn: 'bottom'` (the layout's bottom dock, `Ctrl+Alt+J` toggles it), several instances
allowed. A panel names its shell by its own panel id, so a reload opens the same key and replays the screen. xterm.js
and its stylesheet load in their own chunk only when a terminal panel mounts (`src/ui/xterm-view.ts`). Selecting output
shows **Add Terminal 3-4 to chat** (also ⌘⇧E / Ctrl+Shift+E): the selection (4 000 characters at most) becomes an
annotation draft of the thread (`annotations.add`), the chip the composer sends as a quote.

## Tests

- `test/terminal.test.ts`: a caller from another installation is refused on every call before a supervisor starts;
  the excerpt's line labels, last-row rule and bound.
- `test/terminal.system.test.ts` (real supervisor): open by key, type, follow the echo, reopen the same key returns the
  same pid, it lists as a terminal process, close ends the follow with `Ended`.
