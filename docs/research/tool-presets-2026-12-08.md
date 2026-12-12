# Tool presets: how the best settings screens do it (2026-12-08)

Question: a person manages named role presets (which tools an agent may call) inside a coding-agent app — what do the
best settings screens get right about the list, the states (built-in, edited, hidden) and the actions?

## References

1. **Raycast, AI presets** ([manual](https://manual.raycast.com/ai), [presets docs](https://manual.raycast.com/ai/presets)):
   presets are selected per surface (Quick AI, AI Chat) from a list with a name, a recommendation label and the model each
   uses; a preset is duplicated to customise it and the original stays read-only. Rows are one line, icon, name, a state
   label on the right.
2. **Cursor, custom modes** ([docs](https://cursor.com/docs/agent/modes)): a short list of modes, each with a
   description, a tool/feature list and a keyboard shortcut, chosen from a dropdown and edited in a form with the tool
   toggles as a compact grid. Built-in modes stay system-owned; a person's own mode is marked.
3. **VS Code, extension and settings lists** (in the product; recall): rows are name-first with a quiet secondary line and
   a per-row `…` menu for actions, badges (Installed, Built in, Disabled) sit beside the name, and a disabled item keeps
   its row with an Enable action.
4. **GitHub and Linear filters/labels settings** (in the product; recall): user-created items get Rename, Duplicate,
   Delete behind one menu; system items are labelled "Default".

## What we took

| Element                                                       | Best source         | notrecode before               | Verdict                                                                      |
| ------------------------------------------------------------- | ------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| Row anatomy: name, state badge, one-line description          | Raycast, VS Code    | one dense column of everything | copy: name + badge + counts on line one, description wrapping on line two    |
| State labels Built in / Edited / Hidden rather than absence   | VS Code, Cursor     | no state language at all       | copy: a quiet chip per row, Hidden takes the chip's place                    |
| Reversible actions on the row, not behind a menu (Hide/Reset) | VS Code, Linear     | none                           | adapt: Hide and Reset on the row; Enable replaces Hide when hidden           |
| A disabled item keeps its row                                 | VS Code             | none                           | copy                                                                         |
| Editing a built-in writes a copy                              | Raycast (duplicate) | n/a                            | adapt: Save writes the copy directly and Reset brings the default back       |
| Tool patterns in the row                                      | Cursor (toggles)    | long regex-like strings        | skip: patterns truncate to noise; the row says counts, the editor lists them |
| A form with the allow and never lists                         | Cursor              | none                           | copy                                                                         |

## What none of them do that we need

1. A preset that is a **tool policy**, not a model choice: the row must say how narrow it is without printing patterns.
2. Hiding must work for a **built-in with no copy** (Raycast and Cursor can only switch their own off).
3. The same operations on every channel (CLI, MCP, agent, palette), which a settings-only UI never shows.

## Visual council

Seats: DeepSeek 4.1 Flash (OpenCode Go, mathias), DeepSeek 4.1 Flash (alex), GPT Sol (codex). Three rounds, images at
1280 and 390 px, rounds 2 and 3 shuffled. Every seat said "both sides are notrecode": no public screenshot of Raycast or
Cursor settings could be fetched cleanly from this machine, so no real reference image reached the seats — a gap recorded
here rather than papered over.

| Round | mathias | alex   | sol    | what changed after it                                                                                           |
| ----- | ------- | ------ | ------ | --------------------------------------------------------------------------------------------------------------- |
| 1     | 7/10    | 7/10   | 7/10   | one-line helper text; `All presets` back always drawn; name+description on one row; patterns replaced by counts |
| 2     | 7/10    | 6.8/10 | 7.5/10 | duplicate counts fixed (`15 15 tools` -> `15 tools kept`)                                                       |
| 3     | 8/10    | 7/10   | 8/10   | none: the seats name only the deliberate gaps below                                                             |

Deliberate gaps left: no per-row edit button (the whole row opens the editor, as in the agent list beside it); Hide
sits at the row's right edge on a phone (44 px tall, the panel's target rule); the panel crop cuts the provider's
sidebar on purpose.
