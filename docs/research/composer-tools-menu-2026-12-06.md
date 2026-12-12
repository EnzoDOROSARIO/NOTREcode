# Composer Tools menu (owner round 37, r37-img10), 2026-12-06

The owner: the composer's Tools menu ("Tools for this thread", presets @designer…) "can be improved". It was a port of
dshfiles' `ThreadToolsControl` (`~/dev/dshfiles/plugins/@dshfiles/agents/src/thread-tools-control.tsx`), so dshfiles
had nothing better to copy for this one; the rebuild takes its grammar from DSH's own model picker and the pickers below.

## What was wrong (r37-img10, `presets-*-0{1,5}` before)

1. A three-line header ("Tools for this thread", "Runs with no preset.", "Has all tools.") before any choice.
2. Every row said the same thing twice: "Designer's tools" and `@designer`.
3. Nothing said how two presets differ; the description lived in a tooltip, unreachable on a phone or from the keys.
4. "Reset to the default" was a separate row, greyed out most of the time, and the same choice as the default preset.
5. A footnote ("Applies from the first message.") on every open: helper text the owner's rules reject.

## References

| Product                                                    | What it does for "pick one of a few modes"                                                                        | Source                                                                                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| DSH model picker (notrecode's port, `picker-component.ts`) | List of one-line rows, and a details pane for the row under the keys or the pointer (accounts, effort, fallbacks) | `apps/web/artifacts/desktop-07-picker.png` (seen)                                                                                |
| Raycast list with detail                                   | Compact rows; the selected row's metadata in a detail area that follows the keyboard                              | [Raycast List API, `isShowingDetail`](https://developers.raycast.com/api-reference/user-interface/list) _(recall of the layout)_ |
| Linear dropdowns (status, priority, assignee)              | No title, icon + label rows at ~32–36 px, check on the current value, keyboard first                              | _(recall)_                                                                                                                       |
| ChatGPT / Claude model pickers, Cursor mode picker         | No header; each choice says what it is for; the default/current is marked in the row, not in a separate Reset row | _(recall)_                                                                                                                       |
| dshfiles `ThreadToolsControl`                              | The thread's own agent listed first; picking it clears the override (`requestFor`)                                | `thread-tools-model.ts` (read)                                                                                                   |

## Element → best → today → verdict

| Element            | Best                              | notrecode before                    | Verdict                                                                                                                                                |
| ------------------ | --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Header             | Linear, ChatGPT: none             | Three lines                         | Copy: dropped; the trigger names the choice, the popup keeps its aria-label                                                                            |
| Row                | Linear: icon + name, check        | "Designer's tools" + `@designer`    | Copy: icon, name, check; the duplicate handle and "'s tools" dropped                                                                                   |
| What a choice does | DSH picker / Raycast detail pane  | Tooltip only                        | Copy: a details area under the list for the highlighted row (else the checked one): description, then the tools line                                   |
| Default and Reset  | dshfiles: own agent first, clears | Separate, mostly disabled Reset row | Copy: the default is the first row with a quiet "Default" mark and picks `inherit`; Reset row removed                                                  |
| Footnote           | none of them                      | "Applies from …" every time         | Skip: dropped (the error line stays when a save fails)                                                                                                 |
| Search field       | Linear, Raycast for long lists    | none                                | Skip for now: 9 built-in rows; the kit Menu's typeahead already jumps by name                                                                          |
| Two-line rows      | ChatGPT, Cursor                   | —                                   | Tried and dropped: our descriptions run two lines, so nine rows grew the menu to ~600 px and the clamp cut the "never …" half that tells presets apart |

## Result

`plugins/agent-presets/src/ui/tools.ts`; pictures `apps/web/artifacts/presets-{desktop,phone}-0{1,3,5}-*.png`. The
menu is 9 rows at 36 px (44 px on a phone) plus a three-line details area: about 380 px tall where it was 500.
