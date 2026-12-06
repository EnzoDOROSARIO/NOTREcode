# Context menus, file openers, plugin keys and project scripts (2026-12-06)

What the additions plan's A1–A4 ([plans/work/additions-2026-12-04.md](../../plans/work/additions-2026-12-04.md)) copied,
from which product, and what was left. Sources were read in the reference checkouts on this Mac; a row marked _(recall)_
was not re-read for this note.

## References

| Need                          | Reference                                      | What it does                                                                                                                                                                    | Source                                                                                                                       |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A plugin adds a menu entry    | VS Code `menus` contribution point             | an entry names a menu id (`view/item/context`, `scm/resourceState/context`), a command, a `group@order` and a `when`; the host sorts by group, draws a separator between groups | [VS Code contribution points](https://code.visualstudio.com/api/references/contribution-points#contributes.menus) _(recall)_ |
| A plugin adds a menu entry    | opencode GUI `MenuItem`                        | an entry for a session panel or a server row: label, icon, run callback                                                                                                         | `~/.references/opencode/packages/plugin/src/gui/registries.ts`                                                               |
| A linked path opens           | opencode `LinkHandler`                         | `match`, `open`, `exists`, `priority`: the highest priority match opens the link                                                                                                | same file                                                                                                                    |
| A linked path opens           | VS Code terminal links                         | a `path:line` in output opens the file at that line in the editor that hosts the terminal                                                                                       | _(recall)_                                                                                                                   |
| A plugin's command has a key  | opencode `Command.bind` + Settings › Shortcuts | the key is part of the command's declaration and the shortcut list shows it                                                                                                     | same file                                                                                                                    |
| A plugin's command has a key  | VS Code `keybindings` contribution             | a default key per command, the user's keybindings override it                                                                                                                   | _(recall)_                                                                                                                   |
| A project's run actions       | t3code `ProjectScript`                         | `name`, `command`, `icon`, `runOnWorktreeCreate`, `previewUrl`, a keybinding; one button per script in the header                                                               | `~/.references/t3code/apps/web/src/projectScripts.ts`                                                                        |
| Menus that carry integrations | Linear, Slack message menus                    | "Create issue from message", integrations' actions grouped under the app's own                                                                                                  | _(recall)_                                                                                                                   |

## Element by element

| Element                                | Best at it        | maocode before                    | Verdict                                                                                                          |
| -------------------------------------- | ----------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Entry as data with a menu id           | VS Code           | `PageCommand.menu: 'thread'` only | copy: `MenuItem { menu, command, input templates, group, rank }`, the shell reads it; `PageCommand.menu` removed |
| `when` clauses                         | VS Code           | none                              | adapt: a template naming a fact the menu has empty leaves the entry out; no expression language                  |
| Group separators                       | VS Code           | —                                 | copy: entries sort by `open`, `copy`, `move`, `plugin` and draw as their own section after the menu's own        |
| Message menu                           | Slack, Linear     | Copy only                         | copy: a ⋯ beside Copy only while an entry exists; first filler Add to backlog                                    |
| Changed-file menu                      | VS Code SCM       | none                              | copy: a ⋯ on the Review file row (hover, focus or touch) and a right click; first filler Open in editor          |
| Link handler priority                  | opencode          | inert code                        | copy, matched by extension instead of a function; `exists` dropped (no file probe per drawn path)                |
| `path:line`                            | VS Code terminal  | —                                 | copy: `:42` and GitHub's `#L42`                                                                                  |
| Plugin default key                     | opencode, VS Code | 14 static keys                    | copy the declaration; remapping stays deferred; a clash binds nobody (no load order)                             |
| Project script buttons                 | t3code            | none                              | copy as a ▶ menu (one chip, not a button per script, to keep DSH's bar); a run is a named supervised process     |
| Run on worktree create, key per script | t3code            | —                                 | left for later (plans/31-deferred.md)                                                                            |

## What none of them do that maocode needs

1. Every entry, opener and key is also reachable without the pointer: the palette lists page commands, WebMCP and
   replay run them by id (golden rule 12).
2. A project's scripts load only from a trusted project's settings, so a cloned repository runs nothing on its own.
